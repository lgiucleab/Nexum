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
    /// The trust list does not extend the pinned history (a swapped fork).
    #[error("trust list does not extend the pinned history")]
    Forked,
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

/// A trust list that passed `TrustList::verify`: the only form handouts and
/// rotation accept, so an unverified list from the server can't be used by
/// mistake. Built only by `verify`, so its fields stay private.
#[derive(Clone, Debug)]
pub struct VerifiedTrust {
    /// Devices currently trusted (recovery excluded).
    active: Vec<DevicePublic>,
    /// Devices removed so far.
    removed: Vec<DevicePublic>,
    /// The recovery entry's publics (its sign key is the root).
    recovery: DevicePublic,
}

impl VerifiedTrust {
    /// Devices currently trusted, recovery excluded.
    pub fn active(&self) -> &[DevicePublic] {
        &self.active
    }

    /// The recovery publics, used to wrap epoch keys for recovery.
    pub fn recovery(&self) -> &DevicePublic {
        &self.recovery
    }

    /// Classifies a signer: Ok if it is an active device or the root.
    fn check_signer(&self, signer: &SignPublic) -> Result<(), KeyError> {
        if self.active.iter().any(|d| &d.sign == signer) || &self.recovery.sign == signer {
            Ok(())
        } else if self.removed.iter().any(|d| &d.sign == signer) {
            Err(KeyError::Removed)
        } else {
            Err(KeyError::Untrusted)
        }
    }
}

/// What a device remembers about the last list it accepted: its length and
/// the hash of its last entry. A later list must extend exactly that history.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrustPin {
    /// Entry count of the accepted list.
    pub version: u64,
    /// Chain hash of its last entry (zeros for an empty list).
    pub head: [u8; 32],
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
        let prev = self.pin().head;
        let msg = entry_message(self.version, &prev, &device, &signer.public, state);
        self.entries.push(TrustEntry {
            device,
            added_by: signer.public.clone(),
            state,
            sig: signer.sign(&msg),
        });
        self.version += 1;
    }

    /// Chain hash of every entry, in order.
    fn hashes(&self) -> Vec<[u8; 32]> {
        let mut prev = [0; 32];
        let mut out = Vec::with_capacity(self.entries.len());
        for (i, e) in self.entries.iter().enumerate() {
            let msg = entry_message(i as u64, &prev, &e.device, &e.added_by, e.state);
            prev = entry_hash(&msg, &e.sig);
            out.push(prev);
        }
        out
    }

    /// The pin to store after accepting this (verified) list.
    pub fn pin(&self) -> TrustPin {
        TrustPin {
            version: self.version,
            head: self.hashes().last().copied().unwrap_or([0; 32]),
        }
    }

    /// Refuses a list that does not extend the pinned history: shorter is a
    /// rollback (it could undo a removal), a different entry at the pinned
    /// position is a fork the server swapped in.
    pub fn check_extends(&self, pinned: &TrustPin) -> Result<(), KeyError> {
        if self.version < pinned.version {
            return Err(KeyError::Rollback);
        }
        let Some(at) = pinned.version.checked_sub(1) else {
            return Ok(());
        };
        match self.hashes().get(at as usize) {
            Some(h) if h == &pinned.head => Ok(()),
            _ => Err(KeyError::Forked),
        }
    }

    /// Checks the whole chain against the pinned recovery signing key `root`:
    /// the genesis device is signed by the root, each later entry by the root
    /// or a device active at that point, and one recovery entry, signed by the
    /// root, carries the root's keys. Returns the verified state.
    pub fn verify(&self, root: &SignPublic) -> Result<VerifiedTrust, KeyError> {
        if self.entries.is_empty() || self.version != self.entries.len() as u64 {
            return Err(KeyError::BadChain);
        }
        let mut active: Vec<DevicePublic> = Vec::new();
        let mut removed: Vec<DevicePublic> = Vec::new();
        let mut recovery: Option<DevicePublic> = None;
        let mut head = [0; 32];
        for (i, e) in self.entries.iter().enumerate() {
            let msg = entry_message(i as u64, &head, &e.device, &e.added_by, e.state);
            let by_root = &e.added_by == root;
            if !by_root {
                // The genesis device can only be vouched for by the root.
                if i == 0 {
                    return Err(KeyError::Untrusted);
                }
                if !active.iter().any(|d| d.sign == e.added_by) {
                    let was_removed = removed.iter().any(|d| d.sign == e.added_by);
                    return Err(if was_removed {
                        KeyError::Removed
                    } else {
                        KeyError::Untrusted
                    });
                }
            }
            verify(&e.added_by, &msg, &e.sig)?;
            let id = e.device.id;
            let known = |l: &[DevicePublic]| l.iter().any(|d| d.id == id);
            match e.state {
                // The recovery entry: once, never first, and both signed by and
                // carrying the root key, so no device can claim the slot (it
                // would then be unremovable and receive every epoch key).
                EntryState::Active if id.is_nil() => {
                    if i == 0 || recovery.is_some() || !by_root || &e.device.sign != root {
                        return Err(KeyError::BadChain);
                    }
                    recovery = Some(e.device.clone());
                }
                // A removed id never comes back; a re-paired device gets a new id.
                EntryState::Active => {
                    if known(&active) || known(&removed) {
                        return Err(KeyError::BadChain);
                    }
                    active.push(e.device.clone());
                }
                EntryState::Removed => {
                    let pos = active
                        .iter()
                        .position(|d| d == &e.device)
                        .ok_or(KeyError::BadChain)?;
                    removed.push(active.remove(pos));
                }
            }
            head = entry_hash(&msg, &e.sig);
        }
        Ok(VerifiedTrust {
            active,
            removed,
            recovery: recovery.ok_or(KeyError::BadChain)?,
        })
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

/// Opens a handout addressed to the holder of `me`. The signer must be an
/// active device in the verified list, or the root. The caller inserts the
/// result into its `EpochKeys`.
pub fn accept_handout(
    h: &Handout,
    trust: &VerifiedTrust,
    me: &KemKeyPair,
) -> Result<(u32, SymKey), KeyError> {
    trust.check_signer(&h.signer)?;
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
    trust: &VerifiedTrust,
    me: &SignKeyPair,
) -> (EpochKeys, Vec<Handout>) {
    let epoch = keys.current().map_or(1, |(e, _)| e + 1);
    let key = SymKey::generate();
    let handouts = trust
        .active
        .iter()
        .chain(std::iter::once(&trust.recovery))
        .map(|to| handout(to, epoch, &key, me))
        .collect();
    keys.insert(epoch, key);
    (keys, handouts)
}

#[cfg(test)]
#[path = "keys_tests.rs"]
mod tests;
