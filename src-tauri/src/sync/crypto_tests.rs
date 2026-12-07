//! Tests for the hybrid post-quantum crypto core in `crypto.rs`: KEM wrap and
//! unwrap, symmetric sealing, hybrid signatures, the recovery key text format
//! and the device verification code.

use super::*;

/// Associated data the tests bind, shaped like real callers' `"nexum/v1/<purpose>" || ids`.
const AAD: &[u8] = b"nexum/v1/test\x00id-1";

/// A wrapped secret comes back unchanged for the right key pair and AAD.
#[test]
fn wrap_round_trips() {
    let kp = KemKeyPair::generate();
    let sealed = wrap(&kp.public, b"epoch key", AAD);
    assert_eq!(unwrap(&kp, &sealed, AAD).unwrap().as_slice(), b"epoch key");
    // The public key survives its serde form.
    let json = serde_json::to_string(&kp.public).unwrap();
    let back: KemPublic = serde_json::from_str(&json).unwrap();
    assert_eq!(back, kp.public);
    // A low-order (all-zero) X25519 half is rejected at parse time.
    let mut bad = kp.public.to_bytes();
    bad[MLKEM_PK_LEN..].fill(0);
    assert_eq!(KemPublic::from_bytes(&bad), Err(CryptoError::InvalidKey));
}

/// Flipping any byte of the sealed blob (KEM halves, nonce or ciphertext) fails.
#[test]
fn unwrap_fails_on_tampered_ciphertext() {
    let kp = KemKeyPair::generate();
    let sealed = wrap(&kp.public, b"epoch key", AAD);
    for i in [0, 40, X25519_LEN + MLKEM_CT_LEN + 1, sealed.len() - 1] {
        let mut bad = sealed.clone();
        bad[i] ^= 1;
        assert!(unwrap(&kp, &bad, AAD).is_err(), "byte {i}");
    }
    assert!(unwrap(&kp, &sealed[..10], AAD).is_err(), "truncated");
}

/// Other associated data fails, so a blob can't be replayed under another id.
#[test]
fn unwrap_fails_with_other_aad() {
    let kp = KemKeyPair::generate();
    let sealed = wrap(&kp.public, b"epoch key", AAD);
    assert!(unwrap(&kp, &sealed, b"nexum/v1/test\x00id-2").is_err());
}

/// Another device's key pair can't open a blob wrapped for this one.
#[test]
fn unwrap_fails_for_other_recipient() {
    let kp = KemKeyPair::generate();
    let other = KemKeyPair::generate();
    let sealed = wrap(&kp.public, b"epoch key", AAD);
    assert!(unwrap(&other, &sealed, AAD).is_err());
}

/// Symmetric sealing round-trips and rejects a tampered blob or other AAD.
#[test]
fn seal_round_trips_and_rejects_tamper() {
    let key = SymKey::generate();
    let sealed = seal(&key, AAD, b"record body");
    assert_eq!(open(&key, AAD, &sealed).unwrap().as_slice(), b"record body");
    let mut bad = sealed.clone();
    bad[NONCE_LEN] ^= 1;
    assert!(open(&key, AAD, &bad).is_err());
    assert!(open(&key, b"nexum/v1/other", &sealed).is_err());
    assert!(open(&SymKey::generate(), AAD, &sealed).is_err());
    assert!(open(&key, AAD, &sealed[..5]).is_err());
}

/// A hybrid signature needs both halves: a valid half of one kind spliced
/// with a half that belongs to another message fails either way round.
#[test]
fn signature_needs_both_halves() {
    let kp = SignKeyPair::generate();
    let good = kp.sign(b"message");
    let other = kp.sign(b"other message");
    verify(&kp.public, b"message", &good).unwrap();

    // Broken ML-DSA half, valid Ed25519 half.
    let mut spliced = other.0[..MLDSA_SIG_LEN].to_vec();
    spliced.extend_from_slice(&good.0[MLDSA_SIG_LEN..]);
    assert!(verify(&kp.public, b"message", &Signature(spliced)).is_err());

    // Valid ML-DSA half, broken Ed25519 half.
    let mut spliced = good.0[..MLDSA_SIG_LEN].to_vec();
    spliced.extend_from_slice(&other.0[MLDSA_SIG_LEN..]);
    assert!(verify(&kp.public, b"message", &Signature(spliced)).is_err());

    // Wrong signer and garbage input fail without panicking.
    let stranger = SignKeyPair::generate();
    assert!(verify(&stranger.public, b"message", &good).is_err());
    assert!(verify(&kp.public, b"message", &Signature(vec![1, 2, 3])).is_err());
}

/// The text form parses back to the same secret, ignoring case, spaces and dashes.
#[test]
fn recovery_key_round_trips_text() {
    let key = RecoveryKey::generate();
    let text = key.encode();
    // 52 base32 characters in 13 groups of 4, plus one checksum group.
    assert_eq!(text.split('-').count(), 14);
    assert!(text.split('-').all(|g| g.len() == 4));
    assert_eq!(RecoveryKey::parse(&text).unwrap().encode(), text);
    let sloppy = text.to_lowercase().replace('-', " ");
    assert_eq!(RecoveryKey::parse(&sloppy).unwrap().encode(), text);
    assert!(RecoveryKey::parse("not a key").is_err());
}

/// A typo in the text is caught by the checksum group.
#[test]
fn recovery_parse_rejects_bad_checksum() {
    let text = RecoveryKey::generate().encode();
    let mut chars: Vec<char> = text.chars().collect();
    // Change the first character of the secret to another base32 letter.
    chars[0] = if chars[0] == 'A' { 'B' } else { 'A' };
    let typo: String = chars.into_iter().collect();
    assert!(matches!(
        RecoveryKey::parse(&typo),
        Err(CryptoError::RecoveryChecksum)
    ));
}

/// The same recovery secret always rebuilds the same key pairs.
#[test]
fn recovery_keys_are_deterministic() {
    let key = RecoveryKey::generate();
    let again = RecoveryKey::parse(&key.encode()).unwrap();
    let (kem_a, sign_a) = key.keys();
    let (kem_b, sign_b) = again.keys();
    assert_eq!(kem_a.public, kem_b.public);
    assert_eq!(sign_a.public, sign_b.public);
    let (kem_c, sign_c) = RecoveryKey::generate().keys();
    assert_ne!(kem_a.public, kem_c.public);
    assert_ne!(sign_a.public, sign_c.public);
    // A blob wrapped to the recovery key opens with the rebuilt key pair.
    let sealed = wrap(&kem_a.public, b"epoch key", AAD);
    assert_eq!(
        unwrap(&kem_b, &sealed, AAD).unwrap().as_slice(),
        b"epoch key"
    );
    // Key pairs persist through their byte form (secrets have no serde).
    let back = SignKeyPair::from_bytes(&sign_a.to_bytes()).unwrap();
    assert_eq!(back.public, sign_a.public);
    let back = KemKeyPair::from_bytes(&kem_a.to_bytes()).unwrap();
    assert_eq!(back.public, kem_a.public);
}

/// A new device with fresh keys, plus its pairing nonce.
fn new_device() -> (DevicePublic, PairingNonce) {
    let device = DevicePublic {
        id: Uuid::now_v7(),
        kem: KemKeyPair::generate().public,
        sign: SignKeyPair::generate().public,
    };
    (device, PairingNonce::generate())
}

/// The code is 8 digits and changes when either device key, the approver
/// key or either nonce changes.
#[test]
fn verification_code_changes_with_any_input() {
    let (device, n_new) = new_device();
    let approver = SignKeyPair::generate().public;
    let n_app = PairingNonce::generate();
    let code = verification_code(&device, &approver, &n_new, &n_app);
    assert_eq!(code.len(), 8);
    assert!(code.chars().all(|c| c.is_ascii_digit()));
    assert_eq!(
        code,
        verification_code(&device.clone(), &approver, &n_new, &n_app)
    );

    let other_approver = SignKeyPair::generate().public;
    assert_ne!(
        code,
        verification_code(&device, &other_approver, &n_new, &n_app)
    );
    let swapped_kem = DevicePublic {
        kem: KemKeyPair::generate().public,
        ..device.clone()
    };
    assert_ne!(
        code,
        verification_code(&swapped_kem, &approver, &n_new, &n_app)
    );
    let swapped_sign = DevicePublic {
        sign: SignKeyPair::generate().public,
        ..device.clone()
    };
    assert_ne!(
        code,
        verification_code(&swapped_sign, &approver, &n_new, &n_app)
    );
    let other = PairingNonce::generate();
    assert_ne!(code, verification_code(&device, &approver, &other, &n_app));
    assert_ne!(code, verification_code(&device, &approver, &n_new, &other));
}

/// The device id is not part of the code, so it gives the server nothing to grind.
#[test]
fn verification_code_ignores_device_id() {
    let (device, n_new) = new_device();
    let approver = SignKeyPair::generate().public;
    let n_app = PairingNonce::generate();
    let renamed = DevicePublic {
        id: Uuid::now_v7(),
        ..device.clone()
    };
    assert_eq!(
        verification_code(&device, &approver, &n_new, &n_app),
        verification_code(&renamed, &approver, &n_new, &n_app)
    );
}

/// A commitment opens only with the nonce it was made with.
#[test]
fn commitment_rejects_other_nonce() {
    let (device, n_new) = new_device();
    let c = commitment(&device, &n_new);
    check_commitment(&device, &n_new, &c).unwrap();
    assert_eq!(
        check_commitment(&device, &PairingNonce::generate(), &c),
        Err(CryptoError::BadCommitment)
    );
    // Nonces survive their serde form.
    let json = serde_json::to_string(&n_new).unwrap();
    let back: PairingNonce = serde_json::from_str(&json).unwrap();
    check_commitment(&device, &back, &c).unwrap();
}

/// A commitment opens only for the keys it was made over.
#[test]
fn commitment_rejects_other_keys() {
    let (device, n_new) = new_device();
    let c = commitment(&device, &n_new);
    let swapped_kem = DevicePublic {
        kem: KemKeyPair::generate().public,
        ..device.clone()
    };
    assert!(check_commitment(&swapped_kem, &n_new, &c).is_err());
    let swapped_sign = DevicePublic {
        sign: SignKeyPair::generate().public,
        ..device.clone()
    };
    assert!(check_commitment(&swapped_sign, &n_new, &c).is_err());
}
