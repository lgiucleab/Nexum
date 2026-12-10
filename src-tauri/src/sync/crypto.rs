//! Hybrid post-quantum crypto core for sync. Every primitive pairs a
//! post-quantum algorithm with a classical one, so a break of either alone
//! does not expose synced data:
//!
//! - KEM: ML-KEM-768 + X25519, combined X-Wing style (`wrap` / `unwrap`).
//! - Signatures: ML-DSA-65 + Ed25519; valid only when both verify.
//! - Symmetric: AES-256-GCM with random 96-bit nonces (`seal` / `open`).
//! - Recovery key: a 32-byte secret shown as grouped base32 text, from which
//!   the recovery KEM and signing key pairs are derived.
//!
//! aws-lc-rs provides X25519, Ed25519, AES-GCM, HKDF, SHA-256 and randomness.
//! RustCrypto `ml-kem` and `ml-dsa` provide the post-quantum halves, because
//! seeded (deterministic) key generation is required and aws-lc-rs has none
//! for ML-KEM. Secret key material is kept as seeds in `Zeroizing` buffers and
//! the expanded keys are rebuilt when needed, so there is one secret to wipe.
//!
//! Callers must pass associated data shaped `"nexum/v1/<purpose>" || ids`.

use aws_lc_rs::{aead, agreement, digest, hkdf, rand, signature as ed};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use ml_dsa::{MlDsa65, Signer, Verifier};
use ml_kem::{Decapsulate, DecapsulationKey, Encapsulate, EncapsulationKey, KeyExport, MlKem768};
use serde::{Deserialize, Deserializer, Serialize, Serializer, de};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

/// X25519 public key and shared secret length.
const X25519_LEN: usize = 32;
/// ML-KEM-768 encapsulation (public) key length.
const MLKEM_PK_LEN: usize = 1184;
/// ML-KEM-768 ciphertext length.
const MLKEM_CT_LEN: usize = 1088;
/// ML-DSA-65 verifying (public) key length.
const MLDSA_PK_LEN: usize = 1952;
/// ML-DSA-65 signature length.
const MLDSA_SIG_LEN: usize = 3309;
/// Ed25519 public key length.
const ED25519_PK_LEN: usize = 32;
/// Ed25519 signature length.
const ED25519_SIG_LEN: usize = 64;
/// AES-256-GCM nonce length (96 bits).
const NONCE_LEN: usize = 12;
/// AES-256-GCM tag length.
const TAG_LEN: usize = 16;
/// RFC 4648 base32 alphabet, used for the recovery key text.
const BASE32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/// Base32 characters for the 32-byte recovery secret (256 bits / 5, rounded up).
const RECOVERY_BODY_CHARS: usize = 52;
/// Base32 characters in the recovery checksum group.
const RECOVERY_CHECK_CHARS: usize = 4;

/// Everything that can go wrong. Bad input always gives one of these, never a panic.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum CryptoError {
    /// Key bytes have the wrong length or are not a valid key.
    #[error("invalid key")]
    InvalidKey,
    /// The ciphertext was tampered with, truncated, bound to other associated
    /// data, or meant for another key.
    #[error("decryption failed")]
    Decrypt,
    /// A hybrid signature is malformed or one of its halves does not verify.
    #[error("invalid signature")]
    BadSignature,
    /// The recovery key text has the wrong length or characters.
    #[error("invalid recovery key")]
    InvalidRecoveryKey,
    /// The recovery key text is well formed but its checksum does not match (a typo).
    #[error("recovery key checksum does not match")]
    RecoveryChecksum,
    /// A revealed pairing nonce or key does not match the earlier commitment.
    #[error("pairing commitment does not match")]
    BadCommitment,
}

/// Output length for HKDF expansion; aws-lc-rs takes it as a `KeyType`.
struct Len(usize);

impl hkdf::KeyType for Len {
    /// The number of bytes to expand to.
    fn len(&self) -> usize {
        self.0
    }
}

/// Fills `out` with HKDF-SHA-256(salt = empty, `ikm`, `info`).
pub(crate) fn hkdf_fill(ikm: &[u8], info: &[u8], out: &mut [u8]) {
    hkdf::Salt::new(hkdf::HKDF_SHA256, &[])
        .extract(ikm)
        .expand(&[info], Len(out.len()))
        .and_then(|okm| okm.fill(out))
        // Only fails above 255 * 32 bytes; every caller asks for 32 or 64.
        .expect("HKDF output length within limits");
}

/// Fills `out` from the system CSPRNG.
fn random(out: &mut [u8]) {
    // An RNG failure leaves nothing safe to do; aws-lc-rs aborts in that case too.
    rand::fill(out).expect("system random number generator");
}

/// Implements serde for a public type as a base64 string of its `to_bytes()`,
/// parsed back with `from_bytes()`. Secret types deliberately get no serde, so
/// they can't be written out by accident; they persist via `to_bytes()` only.
macro_rules! serde_as_base64 {
    ($($t:ty),*) => {$(
        impl Serialize for $t {
            /// Serializes as base64 of the byte form.
            fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                s.serialize_str(&B64.encode(&self.to_bytes()[..]))
            }
        }
        impl<'de> Deserialize<'de> for $t {
            /// Deserializes from base64, validating the bytes.
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                let text = String::deserialize(d)?;
                let bytes = B64.decode(text.as_bytes()).map_err(de::Error::custom)?;
                Self::from_bytes(&bytes).map_err(de::Error::custom)
            }
        }
    )*};
}

serde_as_base64!(KemPublic, SignPublic, Signature, PairingNonce);

// ---------------------------------------------------------------- symmetric

/// A 256-bit AES-GCM key (epoch keys, KEM outputs). Wiped on drop.
pub struct SymKey(pub [u8; 32]);

impl SymKey {
    /// A fresh random key.
    pub fn generate() -> Self {
        let mut k = SymKey([0; 32]);
        random(&mut k.0);
        k
    }

    /// The raw key bytes, in a buffer wiped on drop.
    pub fn to_bytes(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new(self.0.to_vec())
    }

    /// Rebuilds a key from exactly 32 bytes.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CryptoError> {
        Ok(SymKey(
            bytes.try_into().map_err(|_| CryptoError::InvalidKey)?,
        ))
    }
}

impl Drop for SymKey {
    /// Wipes the key bytes.
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

/// AES-256-GCM key schedule for `key`.
fn aes_key(key: &SymKey) -> aead::LessSafeKey {
    // A 32-byte key is always accepted for AES-256-GCM.
    aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &key.0).expect("32-byte key"))
}

/// Encrypts `plaintext` bound to `aad`. Output: `nonce (12) || ciphertext || tag (16)`.
pub fn seal(key: &SymKey, aad: &[u8], plaintext: &[u8]) -> Vec<u8> {
    let mut nonce = [0u8; NONCE_LEN];
    random(&mut nonce);
    let mut out = Vec::with_capacity(NONCE_LEN + plaintext.len() + TAG_LEN);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(plaintext);
    let mut body = out.split_off(NONCE_LEN);
    aes_key(key)
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(aad),
            &mut body,
        )
        // Only fails for messages over AES-GCM's ~64 GiB limit.
        .expect("message within AES-GCM size limit");
    out.extend_from_slice(&body);
    out
}

/// Decrypts a `seal` output. Fails if it was tampered with, uses other `aad` or another key.
pub fn open(key: &SymKey, aad: &[u8], sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, CryptoError> {
    if sealed.len() < NONCE_LEN + TAG_LEN {
        return Err(CryptoError::Decrypt);
    }
    let (nonce, body) = sealed.split_at(NONCE_LEN);
    let nonce = aead::Nonce::try_assume_unique_for_key(nonce).map_err(|_| CryptoError::Decrypt)?;
    let mut buf = Zeroizing::new(body.to_vec());
    let len = aes_key(key)
        .open_in_place(nonce, aead::Aad::from(aad), &mut buf)
        .map_err(|_| CryptoError::Decrypt)?
        .len();
    buf.truncate(len);
    Ok(buf)
}

// ---------------------------------------------------------------------- KEM

/// A hybrid KEM public key: ML-KEM-768 encapsulation key + X25519 public key.
/// Always valid: `from_bytes` rejects bad keys, so `wrap` cannot fail.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KemPublic {
    /// The ML-KEM-768 half.
    mlkem: EncapsulationKey<MlKem768>,
    /// The X25519 half.
    x25519: [u8; X25519_LEN],
}

impl KemPublic {
    /// Byte form: `mlkem (1184) || x25519 (32)`.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = self.mlkem.to_bytes().to_vec();
        out.extend_from_slice(&self.x25519);
        out
    }

    /// Parses and validates the byte form.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CryptoError> {
        if bytes.len() != MLKEM_PK_LEN + X25519_LEN {
            return Err(CryptoError::InvalidKey);
        }
        let (pq, x) = bytes.split_at(MLKEM_PK_LEN);
        let pq = pq.try_into().map_err(|_| CryptoError::InvalidKey)?;
        let mlkem = EncapsulationKey::new(&pq).map_err(|_| CryptoError::InvalidKey)?;
        // X25519 gives an all-zero secret (which aws-lc-rs rejects) exactly for
        // low-order points, whatever the private scalar, so one probe agreement
        // proves every later `wrap` to this key succeeds.
        let probe = agreement::PrivateKey::generate(&agreement::X25519)
            .map_err(|_| CryptoError::InvalidKey)?;
        agreement::agree(
            &probe,
            agreement::UnparsedPublicKey::new(&agreement::X25519, x),
            CryptoError::InvalidKey,
            |_| Ok(()),
        )?;
        Ok(KemPublic {
            mlkem,
            x25519: x.try_into().map_err(|_| CryptoError::InvalidKey)?,
        })
    }
}

/// A hybrid KEM secret key, stored as its 64-byte seed. Wiped on drop.
pub struct KemSecret(Zeroizing<[u8; 64]>);

impl KemSecret {
    /// The seed bytes, in a buffer wiped on drop.
    pub fn to_bytes(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new(self.0.to_vec())
    }

    /// Rebuilds a secret from its 64-byte seed.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CryptoError> {
        Ok(KemSecret(Zeroizing::new(
            bytes.try_into().map_err(|_| CryptoError::InvalidKey)?,
        )))
    }

    /// Expands the seed into the ML-KEM decapsulation key and the X25519 private key.
    /// Both halves come from the one seed (HKDF with separate labels), so seeded
    /// key pairs are fully deterministic.
    fn expand(&self) -> (DecapsulationKey<MlKem768>, agreement::PrivateKey) {
        let mut pq = Zeroizing::new([0u8; 64]);
        hkdf_fill(&*self.0, b"nexum/v1/kem/mlkem", &mut *pq);
        let mut x = Zeroizing::new([0u8; X25519_LEN]);
        hkdf_fill(&*self.0, b"nexum/v1/kem/x25519", &mut *x);
        let dk = DecapsulationKey::<MlKem768>::from_seed((*pq).into());
        // Any 32 bytes are a valid X25519 private key (they get clamped).
        let sk = agreement::PrivateKey::from_private_key(&agreement::X25519, &*x)
            .expect("32-byte X25519 private key");
        (dk, sk)
    }
}

/// A hybrid KEM key pair (a device's or the recovery key's).
pub struct KemKeyPair {
    /// The public half, shared with other devices.
    pub public: KemPublic,
    /// The secret half, never leaves the device.
    pub secret: KemSecret,
}

impl KemKeyPair {
    /// A fresh random key pair (a random seed through `from_seed`, so ML-KEM
    /// comes from the RustCrypto crate for both paths).
    pub fn generate() -> Self {
        let mut seed = Zeroizing::new([0u8; 64]);
        random(&mut *seed);
        Self::from_seed(&seed)
    }

    /// The key pair for a 64-byte seed; the same seed always gives the same pair.
    pub fn from_seed(seed: &[u8; 64]) -> Self {
        let secret = KemSecret(Zeroizing::new(*seed));
        let (dk, sk) = secret.expand();
        let x = sk.compute_public_key().expect("X25519 public key");
        let mut x25519 = [0u8; X25519_LEN];
        x25519.copy_from_slice(x.as_ref());
        KemKeyPair {
            public: KemPublic {
                mlkem: dk.encapsulation_key().clone(),
                x25519,
            },
            secret,
        }
    }

    /// Byte form: the 64-byte seed, wiped on drop.
    pub fn to_bytes(&self) -> Zeroizing<Vec<u8>> {
        self.secret.to_bytes()
    }

    /// Rebuilds the key pair from its seed.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CryptoError> {
        let seed: &[u8; 64] = bytes.try_into().map_err(|_| CryptoError::InvalidKey)?;
        Ok(Self::from_seed(seed))
    }
}

/// The hybrid KEM combiner, X-Wing style (draft-connolly-cfrg-xwing-kem):
/// HKDF-SHA-256 over `mlkem_ss || x25519_ss || mlkem_ct || x25519_ct ||
/// x25519_pk_recipient` with info `"nexum/v1/kem"`. Hashing the X25519
/// ciphertext and recipient key in keeps the result bound to this exchange
/// even if one KEM is broken.
fn combine(
    mlkem_ss: &[u8],
    x25519_ss: &[u8],
    mlkem_ct: &[u8],
    x25519_ct: &[u8],
    x25519_pk: &[u8],
) -> SymKey {
    let ikm = Zeroizing::new([mlkem_ss, x25519_ss, mlkem_ct, x25519_ct, x25519_pk].concat());
    let mut key = SymKey([0; 32]);
    hkdf_fill(&ikm, b"nexum/v1/kem", &mut key.0);
    key
}

/// Encrypts `plaintext` to the holder of `to`, bound to `aad`.
/// Output: `x25519_ct (32) || mlkem_ct (1088) || seal(...)`.
pub fn wrap(to: &KemPublic, plaintext: &[u8], aad: &[u8]) -> Vec<u8> {
    let (mlkem_ct, mlkem_ss) = to.mlkem.encapsulate();
    let mlkem_ss = Zeroizing::new(<[u8; 32]>::from(mlkem_ss));
    let eph = agreement::PrivateKey::generate(&agreement::X25519).expect("X25519 key generation");
    let eph_pk = eph.compute_public_key().expect("X25519 public key");
    let x25519_ss = agreement::agree(
        &eph,
        agreement::UnparsedPublicKey::new(&agreement::X25519, &to.x25519),
        (),
        |ss| Ok(Zeroizing::new(ss.to_vec())),
    )
    // `KemPublic::from_bytes` already proved agreement with this key succeeds.
    .expect("X25519 agreement with a validated key");
    let key = combine(
        &*mlkem_ss,
        &x25519_ss,
        mlkem_ct.as_slice(),
        eph_pk.as_ref(),
        &to.x25519,
    );
    let mut out = eph_pk.as_ref().to_vec();
    out.extend_from_slice(mlkem_ct.as_slice());
    out.extend_from_slice(&seal(&key, aad, plaintext));
    out
}

/// Decrypts a `wrap` output with the recipient's key pair. Fails on tampering,
/// other `aad` or another recipient (ML-KEM's implicit rejection yields a
/// wrong key, which the AEAD then rejects).
pub fn unwrap(
    with: &KemKeyPair,
    sealed: &[u8],
    aad: &[u8],
) -> Result<Zeroizing<Vec<u8>>, CryptoError> {
    if sealed.len() < X25519_LEN + MLKEM_CT_LEN + NONCE_LEN + TAG_LEN {
        return Err(CryptoError::Decrypt);
    }
    let (x25519_ct, rest) = sealed.split_at(X25519_LEN);
    let (mlkem_ct, body) = rest.split_at(MLKEM_CT_LEN);
    let (dk, sk) = with.secret.expand();
    let ct = mlkem_ct.try_into().map_err(|_| CryptoError::Decrypt)?;
    let mlkem_ss = Zeroizing::new(<[u8; 32]>::from(dk.decapsulate(&ct)));
    let x25519_ss = agreement::agree(
        &sk,
        agreement::UnparsedPublicKey::new(&agreement::X25519, x25519_ct),
        CryptoError::Decrypt,
        |ss| Ok(Zeroizing::new(ss.to_vec())),
    )?;
    let key = combine(
        &*mlkem_ss,
        &x25519_ss,
        mlkem_ct,
        x25519_ct,
        &with.public.x25519,
    );
    open(&key, aad, body)
}

// --------------------------------------------------------------- signatures

/// A hybrid signing public key: `mldsa (1952) || ed25519 (32)`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SignPublic(Vec<u8>);

impl SignPublic {
    /// The byte form.
    pub fn to_bytes(&self) -> Vec<u8> {
        self.0.clone()
    }

    /// Parses the byte form (length check; the halves are checked when verifying).
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CryptoError> {
        if bytes.len() != MLDSA_PK_LEN + ED25519_PK_LEN {
            return Err(CryptoError::InvalidKey);
        }
        Ok(SignPublic(bytes.to_vec()))
    }
}

/// A hybrid signing secret key, stored as its 64-byte seed. Wiped on drop.
pub struct SignSecret(Zeroizing<[u8; 64]>);

impl SignSecret {
    /// The seed bytes, in a buffer wiped on drop.
    pub fn to_bytes(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new(self.0.to_vec())
    }

    /// Rebuilds a secret from its 64-byte seed.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CryptoError> {
        Ok(SignSecret(Zeroizing::new(
            bytes.try_into().map_err(|_| CryptoError::InvalidKey)?,
        )))
    }

    /// Expands the seed into the ML-DSA-65 and Ed25519 signing keys, each from
    /// its own HKDF label so both halves are deterministic from the one seed.
    fn expand(&self) -> (ml_dsa::SigningKey<MlDsa65>, ed::Ed25519KeyPair) {
        let mut pq = Zeroizing::new([0u8; 32]);
        hkdf_fill(&*self.0, b"nexum/v1/sign/mldsa", &mut *pq);
        let mut classic = Zeroizing::new([0u8; 32]);
        hkdf_fill(&*self.0, b"nexum/v1/sign/ed25519", &mut *classic);
        let mldsa = ml_dsa::SigningKey::<MlDsa65>::from_seed(&ml_dsa::B32::from(*pq));
        // Any 32-byte seed is a valid Ed25519 key.
        let ed25519 =
            ed::Ed25519KeyPair::from_seed_unchecked(&*classic).expect("32-byte Ed25519 seed");
        (mldsa, ed25519)
    }
}

/// A hybrid signing key pair (a device's or the recovery key's).
pub struct SignKeyPair {
    /// The public half, shared with other devices.
    pub public: SignPublic,
    /// The secret half, never leaves the device.
    pub secret: SignSecret,
}

/// A hybrid signature: `mldsa (3309) || ed25519 (64)`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Signature(Vec<u8>);

impl Signature {
    /// The byte form.
    pub fn to_bytes(&self) -> Vec<u8> {
        self.0.clone()
    }

    /// Parses the byte form (length check; `verify` does the rest).
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CryptoError> {
        if bytes.len() != MLDSA_SIG_LEN + ED25519_SIG_LEN {
            return Err(CryptoError::BadSignature);
        }
        Ok(Signature(bytes.to_vec()))
    }
}

impl SignKeyPair {
    /// A fresh random key pair (a random seed through `from_seed`).
    pub fn generate() -> Self {
        let mut seed = Zeroizing::new([0u8; 64]);
        random(&mut *seed);
        Self::from_seed(&seed)
    }

    /// The key pair for a 64-byte seed; the same seed always gives the same pair.
    pub fn from_seed(seed: &[u8; 64]) -> Self {
        use ed::KeyPair as _;
        let secret = SignSecret(Zeroizing::new(*seed));
        let (mldsa, ed25519) = secret.expand();
        let mut public = mldsa.expanded_key().verifying_key().encode().to_vec();
        public.extend_from_slice(ed25519.public_key().as_ref());
        SignKeyPair {
            public: SignPublic(public),
            secret,
        }
    }

    /// Signs `msg` with both algorithms (ML-DSA in its deterministic variant).
    pub fn sign(&self, msg: &[u8]) -> Signature {
        let (mldsa, ed25519) = self.secret.expand();
        let mut sig = mldsa.sign(msg).encode().to_vec();
        sig.extend_from_slice(ed25519.sign(msg).as_ref());
        Signature(sig)
    }

    /// Byte form: the 64-byte seed, wiped on drop.
    pub fn to_bytes(&self) -> Zeroizing<Vec<u8>> {
        self.secret.to_bytes()
    }

    /// Rebuilds the key pair from its seed.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CryptoError> {
        let seed: &[u8; 64] = bytes.try_into().map_err(|_| CryptoError::InvalidKey)?;
        Ok(Self::from_seed(seed))
    }
}

/// Checks a hybrid signature: valid only when both ML-DSA-65 and Ed25519 verify.
pub fn verify(public: &SignPublic, msg: &[u8], sig: &Signature) -> Result<(), CryptoError> {
    if sig.0.len() != MLDSA_SIG_LEN + ED25519_SIG_LEN
        || public.0.len() != MLDSA_PK_LEN + ED25519_PK_LEN
    {
        return Err(CryptoError::BadSignature);
    }
    let (pq_sig, ed_sig) = sig.0.split_at(MLDSA_SIG_LEN);
    let (pq_pk, ed_pk) = public.0.split_at(MLDSA_PK_LEN);
    let pq_pk = pq_pk.try_into().map_err(|_| CryptoError::BadSignature)?;
    let vk = ml_dsa::VerifyingKey::<MlDsa65>::decode(&pq_pk);
    let pq_ok = ml_dsa::Signature::<MlDsa65>::try_from(pq_sig)
        .map(|s| vk.verify(msg, &s).is_ok())
        .unwrap_or(false);
    let ed_ok = ed::UnparsedPublicKey::new(&ed::ED25519, ed_pk)
        .verify(msg, ed_sig)
        .is_ok();
    if pq_ok && ed_ok {
        Ok(())
    } else {
        Err(CryptoError::BadSignature)
    }
}

// ------------------------------------------------------------- recovery key

/// The 32-byte recovery secret the user writes down. Wiped on drop.
pub struct RecoveryKey(Zeroizing<[u8; 32]>);

/// RFC 4648 base32 without padding.
fn base32(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(5) * 8);
    let (mut acc, mut bits) = (0u32, 0u32);
    for &b in bytes {
        // Only the low `bits` bits of `acc` matter; higher ones fall off the u32.
        acc = (acc << 8) | u32::from(b);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(BASE32[((acc >> bits) & 31) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(BASE32[((acc << (5 - bits)) & 31) as usize] as char);
    }
    out
}

impl RecoveryKey {
    /// A fresh random recovery secret.
    pub fn generate() -> Self {
        let mut key = RecoveryKey(Zeroizing::new([0; 32]));
        random(&mut *key.0);
        key
    }

    /// The text shown to the user: 13 groups of 4 base32 characters for the
    /// secret plus a 4-character checksum group (first 20 bits of SHA-256 of
    /// the secret), all joined by `-`.
    pub fn encode(&self) -> String {
        let mut chars = Zeroizing::new(base32(&*self.0));
        let hash = digest::digest(&digest::SHA256, &*self.0);
        chars.push_str(&base32(&hash.as_ref()[..3])[..RECOVERY_CHECK_CHARS]);
        let groups: Vec<&str> = chars
            .as_bytes()
            .chunks(4)
            // Base32 output is ASCII, so every chunk is valid UTF-8.
            .map(|g| std::str::from_utf8(g).unwrap_or_default())
            .collect();
        groups.join("-")
    }

    /// Parses the text form, ignoring case, spaces and dashes. A typo that
    /// leaves the text well formed is caught by the checksum group.
    pub fn parse(text: &str) -> Result<Self, CryptoError> {
        let clean: Zeroizing<Vec<u8>> = Zeroizing::new(
            text.bytes()
                .filter(|b| !b.is_ascii_whitespace() && *b != b'-')
                .map(|b| b.to_ascii_uppercase())
                .collect(),
        );
        if clean.len() != RECOVERY_BODY_CHARS + RECOVERY_CHECK_CHARS {
            return Err(CryptoError::InvalidRecoveryKey);
        }
        let mut key = RecoveryKey(Zeroizing::new([0; 32]));
        let (mut acc, mut bits, mut n) = (0u32, 0u32, 0usize);
        for &c in &clean[..RECOVERY_BODY_CHARS] {
            let v = BASE32
                .iter()
                .position(|&a| a == c)
                .ok_or(CryptoError::InvalidRecoveryKey)?;
            acc = (acc << 5) | v as u32;
            bits += 5;
            if bits >= 8 {
                bits -= 8;
                key.0[n] = (acc >> bits) as u8;
                n += 1;
            }
        }
        // 52 characters carry 260 bits; the 4 spare bits must be zero, so each
        // secret has exactly one text form.
        let spare = acc & 0b1111;
        acc.zeroize();
        if spare != 0 {
            return Err(CryptoError::InvalidRecoveryKey);
        }
        let expected = Zeroizing::new(key.encode().replace('-', ""));
        if expected.as_bytes() != &clean[..] {
            return Err(CryptoError::RecoveryChecksum);
        }
        Ok(key)
    }

    /// The recovery KEM and signing key pairs, derived from the secret with
    /// HKDF (info `"nexum/v1/recovery/kem"` and `"nexum/v1/recovery/sign"`).
    pub fn keys(&self) -> (KemKeyPair, SignKeyPair) {
        let mut seed = Zeroizing::new([0u8; 64]);
        hkdf_fill(&*self.0, b"nexum/v1/recovery/kem", &mut *seed);
        let kem = KemKeyPair::from_seed(&seed);
        hkdf_fill(&*self.0, b"nexum/v1/recovery/sign", &mut *seed);
        let sign = SignKeyPair::from_seed(&seed);
        (kem, sign)
    }

    /// The raw secret, in a buffer wiped on drop.
    pub fn to_bytes(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new(self.0.to_vec())
    }

    /// Rebuilds a recovery key from its 32-byte secret.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CryptoError> {
        Ok(RecoveryKey(Zeroizing::new(
            bytes.try_into().map_err(|_| CryptoError::InvalidKey)?,
        )))
    }
}

// ------------------------------------------------------------- verification

/// A device's public identity: its id and hybrid public keys.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DevicePublic {
    /// The device id.
    pub id: Uuid,
    /// Its KEM public key (others wrap epoch keys to it).
    pub kem: KemPublic,
    /// Its signing public key.
    pub sign: SignPublic,
}

/// A random 32-byte nonce each side contributes to the pairing code. It is
/// public once revealed, so it has serde.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PairingNonce([u8; 32]);

impl PairingNonce {
    /// A fresh random nonce.
    pub fn generate() -> Self {
        let mut n = PairingNonce([0; 32]);
        random(&mut n.0);
        n
    }

    /// The nonce bytes.
    pub fn to_bytes(&self) -> Vec<u8> {
        self.0.to_vec()
    }

    /// Rebuilds a nonce from exactly 32 bytes.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CryptoError> {
        Ok(PairingNonce(
            bytes.try_into().map_err(|_| CryptoError::InvalidKey)?,
        ))
    }
}

/// The new device's commitment to its keys and nonce:
/// SHA-256(`"nexum/v1/commit" || kem || sign || nonce_new`). Published with the
/// keys, before the approver's nonce is known.
pub fn commitment(new_device: &DevicePublic, nonce_new: &PairingNonce) -> [u8; 32] {
    let mut ctx = digest::Context::new(&digest::SHA256);
    ctx.update(b"nexum/v1/commit");
    ctx.update(&new_device.kem.to_bytes());
    ctx.update(&new_device.sign.0);
    ctx.update(&nonce_new.0);
    let mut out = [0u8; 32];
    out.copy_from_slice(ctx.finish().as_ref());
    out
}

/// Checks (in constant time) that the revealed keys and nonce match `commitment`.
pub fn check_commitment(
    new_device: &DevicePublic,
    nonce_new: &PairingNonce,
    commitment_value: &[u8; 32],
) -> Result<(), CryptoError> {
    aws_lc_rs::constant_time::verify_slices_are_equal(
        &commitment(new_device, nonce_new),
        commitment_value,
    )
    .map_err(|_| CryptoError::BadCommitment)
}

/// The 8-digit code both devices show during pairing (leading zeros kept):
/// SHA-256(`"nexum/v1/verify" || new kem || new sign || approver sign ||
/// nonce_new || nonce_approver`). The device id is not hashed.
///
/// This is the numeric-comparison short authentication string (SAS) pattern
/// with commit-then-reveal, as in Bluetooth numeric comparison and ZRTP. The
/// order matters:
/// 1. The new device publishes its keys and `commitment(keys, nonce_new)`.
/// 2. The approver posts its signing key and `nonce_approver`.
/// 3. Only then does the new device reveal `nonce_new`.
/// 4. The approver runs `check_commitment`.
/// 5. Both show this code and the user compares them.
///
/// Because each side fixes its input before seeing the other's nonce, a
/// server that swaps keys gets one 1-in-10^8 guess per pairing instead of
/// being able to grind keys offline until the codes match.
pub fn verification_code(
    new_device: &DevicePublic,
    approver: &SignPublic,
    nonce_new: &PairingNonce,
    nonce_approver: &PairingNonce,
) -> String {
    let mut ctx = digest::Context::new(&digest::SHA256);
    ctx.update(b"nexum/v1/verify");
    // Every field has a fixed length, so plain concatenation is unambiguous.
    ctx.update(&new_device.kem.to_bytes());
    ctx.update(&new_device.sign.0);
    ctx.update(&approver.0);
    ctx.update(&nonce_new.0);
    ctx.update(&nonce_approver.0);
    let hash = ctx.finish();
    let mut first = [0u8; 8];
    first.copy_from_slice(&hash.as_ref()[..8]);
    // 2^64 is so much larger than 10^8 that the modulo bias is negligible.
    format!("{:08}", u64::from_be_bytes(first) % 100_000_000)
}

#[cfg(test)]
#[path = "crypto_tests.rs"]
mod tests;
