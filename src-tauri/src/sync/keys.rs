//! Epoch keys, the signed device trust list and key handouts for sync.
//!
//! - `EpochKeys` holds one symmetric key per epoch. Removing a device starts a
//!   new epoch (`rotate`), whose key is handed only to the devices still trusted.
//! - A `TrustList` is an append-only, hash-chained log of signed entries. Its
//!   root of trust is the recovery signing public key, which each device pins.
//!   The server stores and relays the list but can't add a device or a key,
//!   because it holds no trusted signing key.
//! - A `Handout` is an epoch key wrapped to one device's KEM public key and
//!   signed by a trusted device (or the recovery key).
//!
//! Every signature covers a domain-prefixed byte string with fixed-length or
//! length-prefixed fields, so no two different messages encode the same way.

use std::collections::BTreeMap;

use aws_lc_rs::digest;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::crypto::{
    CryptoError, DevicePublic, KemKeyPair, KemPublic, SignKeyPair, SignPublic, Signature, SymKey,
    unwrap, verify, wrap,
};

/// Domain prefix of a signed trust entry.
const TRUST_ENTRY_DOMAIN: &[u8] = b"nexum/v1/trust-entry";
/// Domain prefix of a handout's signature and its wrap associated data.
const HANDOUT_DOMAIN: &[u8] = b"nexum/v1/handout";

/// Why a trust list or handout was refused.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum KeyError {
    /// A signature, key or ciphertext failed at the crypto layer.
    #[error(transparent)]
    Crypto(#[from] CryptoError),
    /// Signed by a key that is neither an active device nor the root.
    #[error("signer is not trusted")]
    Untrusted,
    /// Signed by a device after it was removed.
    #[error("signer was removed")]
    Removed,
    /// The trust list is older than the version this device has pinned.
    #[error("trust list is older than the pinned version")]
    Rollback,
    /// The list is empty, its version is wrong, or an entry breaks the rules
    /// (a duplicate device, removing an unknown device, a bad recovery entry).
    #[error("trust list is malformed")]
    BadChain,
    /// No key is held for the requested epoch.
    #[error("unknown epoch")]
    UnknownEpoch,
}

// --------------------------------------------------------------- epoch keys

/// The epoch keys this device holds. Keys are wiped on drop by `SymKey`.
#[derive(Default)]
pub struct EpochKeys {
    /// Epoch number to key.
    pub epochs: BTreeMap<u32, SymKey>,
}

impl EpochKeys {
    /// Adds (or replaces) the key for `epoch`.
    pub fn insert(&mut self, epoch: u32, key: SymKey) {
        self.epochs.insert(epoch, key);
    }

    /// The key for `epoch`.
    pub fn get(&self, epoch: u32) -> Result<&SymKey, KeyError> {
        self.epochs.get(&epoch).ok_or(KeyError::UnknownEpoch)
    }

    /// The newest epoch and its key, used for new writes.
    pub fn current(&self) -> Option<(u32, &SymKey)> {
        self.epochs.last_key_value().map(|(e, k)| (*e, k))
    }
}

// --------------------------------------------------------------- trust list

/// Whether an entry adds a device or removes it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum EntryState {
    /// The device joins the list.
    Active,
    /// The device leaves the list; nothing it signs afterwards is accepted.
    Removed,
}

/// One signed, appended change to the trust list. The recovery entry is an
/// entry whose device id is `Uuid::nil()` and whose keys are the recovery
/// publics, so devices can wrap epoch keys for recovery.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrustEntry {
    /// The device being added or removed.
    pub device: DevicePublic,
    /// The signing key that signed this entry.
    pub added_by: SignPublic,
    /// Add or remove.
    pub state: EntryState,
    /// Signature by `added_by` over `entry_message`.
    pub sig: Signature,
}

/// The append-only device trust list. `version` equals the entry count, so a
/// device that pins it can spot a server serving an older (truncated) list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrustList {
    /// The entries in append order.
    pub entries: Vec<TrustEntry>,
    /// Bumped by one per appended entry.
    pub version: u64,
}

/// Appends `bytes` with a 4-byte big-endian length prefix.
fn put(buf: &mut Vec<u8>, bytes: &[u8]) {
    buf.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    buf.extend_from_slice(bytes);
}

/// The canonical bytes signed for entry `index`. `prev` is the hash of the
/// previous entry (zeros for the first), so an entry is only valid at its
/// place in this exact history: entries can't be reordered or spliced in.
fn entry_message(
    index: u64,
    prev: &[u8; 32],
    device: &DevicePublic,
    added_by: &SignPublic,
    state: EntryState,
) -> Vec<u8> {
    let mut m = TRUST_ENTRY_DOMAIN.to_vec();
    m.extend_from_slice(&index.to_be_bytes());
    m.extend_from_slice(prev);
    m.extend_from_slice(device.id.as_bytes());
    put(&mut m, &device.kem.to_bytes());
    put(&mut m, &device.sign.to_bytes());
    put(&mut m, &added_by.to_bytes());
    m.push(match state {
        EntryState::Active => 1,
        EntryState::Removed => 2,
    });
    m
}

/// Chain hash of an entry: SHA-256 over its signed message and signature.
fn entry_hash(msg: &[u8], sig: &Signature) -> [u8; 32] {
    let mut ctx = digest::Context::new(&digest::SHA256);
    ctx.update(msg);
    ctx.update(&sig.to_bytes());
    ctx.finish()
        .as_ref()
        .try_into()
        .expect("SHA-256 is 32 bytes")
}

/// The state a list describes once all its entries are applied.
#[derive(Default)]
struct Replay {
    /// Devices currently trusted (recovery excluded).
    active: Vec<DevicePublic>,
    /// Devices removed so far.
    removed: Vec<DevicePublic>,
    /// The recovery entry's publics.
    recovery: Option<DevicePublic>,
    /// Hash of the last entry, the `prev` for the next append.
    head: [u8; 32],
}

impl Replay {
    /// Classifies a signer: Ok if it is an active device or the recovery key.
    fn check_signer(&self, signer: &SignPublic) -> Result<(), KeyError> {
        if self.active.iter().any(|d| &d.sign == signer)
            || self.recovery.as_ref().is_some_and(|r| &r.sign == signer)
        {
            Ok(())
        } else if self.removed.iter().any(|d| &d.sign == signer) {
            Err(KeyError::Removed)
        } else {
            Err(KeyError::Untrusted)
        }
    }
}

impl TrustList {
    /// Starts a list during first setup, while the user holds the recovery
    /// key: the first device, then the recovery entry, both signed by `root`.
    pub fn genesis(first: DevicePublic, recovery_kem: KemPublic, root: &SignKeyPair) -> Self {
        let mut list = TrustList {
            entries: Vec::new(),
            version: 0,
        };
        list.append(first, EntryState::Active, root);
        let recovery = DevicePublic {
            id: Uuid::nil(),
            kem: recovery_kem,
            sign: root.public.clone(),
        };
        list.append(recovery, EntryState::Active, root);
        list
    }

    /// Signs and appends an entry. It does not check that `signer` is trusted;
    /// `verify` on the receiving devices does.
    pub fn append(&mut self, device: DevicePublic, state: EntryState, signer: &SignKeyPair) {
        let prev = self.head();
        let msg = entry_message(self.version, &prev, &device, &signer.public, state);
        self.entries.push(TrustEntry {
            device,
            added_by: signer.public.clone(),
            state,
            sig: signer.sign(&msg),
        });
        self.version += 1;
    }

    /// Hash of the last entry (zeros when empty).
    fn head(&self) -> [u8; 32] {
        let mut prev = [0; 32];
        for (i, e) in self.entries.iter().enumerate() {
            let msg = entry_message(i as u64, &prev, &e.device, &e.added_by, e.state);
            prev = entry_hash(&msg, &e.sig);
        }
        prev
    }

    /// Checks the whole chain against the pinned recovery signing key `root`:
    /// the genesis device is signed by the root, each later entry by the root
    /// or a device active at that point, and one recovery entry carries the
    /// root's keys.
    pub fn verify(&self, root: &SignPublic) -> Result<(), KeyError> {
        self.replay(Some(root)).map(|_| ())
    }

    /// Refuses a list older than the version this device last accepted, so
    /// the server can't undo a removal by serving an earlier copy.
    pub fn check_not_older(&self, pinned_version: u64) -> Result<(), KeyError> {
        if self.version < pinned_version {
            Err(KeyError::Rollback)
        } else {
            Ok(())
        }
    }

    /// Applies every entry in order. With `root`, also checks who signed each
    /// entry and the signatures; without it, the list must already be verified.
    fn replay(&self, root: Option<&SignPublic>) -> Result<Replay, KeyError> {
        if self.entries.is_empty() || self.version != self.entries.len() as u64 {
            return Err(KeyError::BadChain);
        }
        let mut r = Replay::default();
        for (i, e) in self.entries.iter().enumerate() {
            let msg = entry_message(i as u64, &r.head, &e.device, &e.added_by, e.state);
            if let Some(root) = root {
                let by_root = &e.added_by == root;
                if !by_root {
                    // The genesis device can only be vouched for by the root.
                    if i == 0 {
                        return Err(KeyError::Untrusted);
                    }
                    if !r.active.iter().any(|d| d.sign == e.added_by) {
                        let removed = r.removed.iter().any(|d| d.sign == e.added_by);
                        return Err(if removed {
                            KeyError::Removed
                        } else {
                            KeyError::Untrusted
                        });
                    }
                }
                verify(&e.added_by, &msg, &e.sig)?;
            }
            let id = e.device.id;
            let known = |l: &[DevicePublic]| l.iter().any(|d| d.id == id);
            match e.state {
                // The recovery entry: once, never first, self-signed by the
                // root key (so with `root` checked above, its sign key is root).
                EntryState::Active if id.is_nil() => {
                    if i == 0 || r.recovery.is_some() || e.device.sign != e.added_by {
                        return Err(KeyError::BadChain);
                    }
                    r.recovery = Some(e.device.clone());
                }
                // A removed id never comes back; a re-paired device gets a new id.
                EntryState::Active => {
                    if known(&r.active) || known(&r.removed) {
                        return Err(KeyError::BadChain);
                    }
                    r.active.push(e.device.clone());
                }
                EntryState::Removed => {
                    let pos = r
                        .active
                        .iter()
                        .position(|d| d == &e.device)
                        .ok_or(KeyError::BadChain)?;
                    r.removed.push(r.active.remove(pos));
                }
            }
            r.head = entry_hash(&msg, &e.sig);
        }
        if r.recovery.is_none() {
            return Err(KeyError::BadChain);
        }
        Ok(r)
    }
}

// ----------------------------------------------------------------- handouts

/// One epoch key wrapped to one device and signed by a trusted key.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Handout {
    /// Recipient device id (`Uuid::nil()` for recovery).
    pub device: Uuid,
    /// The epoch of the wrapped key.
    pub epoch: u32,
    /// `wrap(recipient kem, key bytes, handout_aad)`.
    pub sealed: Vec<u8>,
    /// Who signed the handout.
    pub signer: SignPublic,
    /// Signature over `handout_aad || sealed`.
    pub sig: Signature,
}

/// `"nexum/v1/handout" || device id (16) || epoch (4, big-endian)`: the wrap
/// associated data and the fixed-length prefix of the signed message.
fn handout_aad(device: Uuid, epoch: u32) -> Vec<u8> {
    let mut m = HANDOUT_DOMAIN.to_vec();
    m.extend_from_slice(device.as_bytes());
    m.extend_from_slice(&epoch.to_be_bytes());
    m
}

/// Wraps and signs one epoch key for `to`.
fn handout(to: &DevicePublic, epoch: u32, key: &SymKey, me: &SignKeyPair) -> Handout {
    let aad = handout_aad(to.id, epoch);
    let sealed = wrap(&to.kem, &key.to_bytes(), &aad);
    // The sealed bytes go last, so the fixed-length prefix keeps it unambiguous.
    let mut msg = aad;
    msg.extend_from_slice(&sealed);
    Handout {
        device: to.id,
        epoch,
        sealed,
        signer: me.public.clone(),
        sig: me.sign(&msg),
    }
}

/// Hands every epoch key in `keys` to `to` (a newly paired device or
/// recovery), signed by `me`.
pub fn make_handout(keys: &EpochKeys, to: &DevicePublic, me: &SignKeyPair) -> Vec<Handout> {
    keys.epochs
        .iter()
        .map(|(epoch, key)| handout(to, *epoch, key, me))
        .collect()
}

/// Opens a handout addressed to the holder of `me`. `trust` must already have
/// passed `verify` against the pinned root; the signer must be an active
/// device in it or the root. The caller inserts the result into its `EpochKeys`.
pub fn accept_handout(
    h: &Handout,
    trust: &TrustList,
    me: &KemKeyPair,
) -> Result<(u32, SymKey), KeyError> {
    trust.replay(None)?.check_signer(&h.signer)?;
    let aad = handout_aad(h.device, h.epoch);
    let mut msg = aad.clone();
    msg.extend_from_slice(&h.sealed);
    verify(&h.signer, &msg, &h.sig)?;
    let key = unwrap(me, &h.sealed, &aad)?;
    Ok((h.epoch, SymKey::from_bytes(&key)?))
}

/// Starts a new epoch (newest + 1) with a fresh key, and hands that key to
/// every active device in `trust` (including `me`'s) and to recovery. Removed
/// devices get nothing, which is what locks them out of new writes.
pub fn rotate(
    mut keys: EpochKeys,
    trust: &TrustList,
    me: &SignKeyPair,
) -> Result<(EpochKeys, Vec<Handout>), KeyError> {
    let state = trust.replay(None)?;
    let epoch = keys.current().map_or(1, |(e, _)| e + 1);
    let key = SymKey::generate();
    let handouts = state
        .active
        .iter()
        .chain(state.recovery.iter())
        .map(|to| handout(to, epoch, &key, me))
        .collect();
    keys.insert(epoch, key);
    Ok((keys, handouts))
}

#[cfg(test)]
#[path = "keys_tests.rs"]
mod tests;
