//! Tests for epoch keys and the signed device trust list in
//! `keys.rs`: who may sign trust entries and key handouts, what a removal
//! revokes, rotation, and rollback protection.

use super::*;
use crate::sync::crypto::{RecoveryKey, open, seal};

/// A test device: its public row plus both secret key pairs.
struct Dev {
    /// The public halves as published in the trust list.
    public: DevicePublic,
    /// Encryption pair, used to accept handouts.
    kem: KemKeyPair,
    /// Signing pair, used to sign entries and handouts.
    sign: SignKeyPair,
}

/// Makes a device with fresh keys.
fn dev() -> Dev {
    let kem = KemKeyPair::generate();
    let sign = SignKeyPair::generate();
    Dev {
        public: DevicePublic {
            id: Uuid::now_v7(),
            kem: kem.public.clone(),
            sign: sign.public.clone(),
        },
        kem,
        sign,
    }
}

/// The recovery pairs and a list whose genesis device is `a`.
fn setup(a: &Dev) -> (KemKeyPair, SignKeyPair, TrustList) {
    let (rkem, rsign) = RecoveryKey::generate().keys();
    let list = TrustList::genesis(a.public.clone(), rkem.public.clone(), &rsign);
    list.verify(&rsign.public).unwrap();
    (rkem, rsign, list)
}

/// An `EpochKeys` holding one fresh key for `epoch`.
fn ring(epoch: u32) -> EpochKeys {
    let mut k = EpochKeys::default();
    k.insert(epoch, SymKey::generate());
    k
}

/// A handout signed by a key that is not in the list (say, the server's) is refused.
#[test]
fn handout_from_untrusted_signer_is_rejected() {
    let a = dev();
    let (_, rsign, list) = setup(&a);
    let trust = list.verify(&rsign.public).unwrap();
    let server = SignKeyPair::generate();
    let h = make_handout(&ring(1), &a.public, &server).remove(0);
    assert!(matches!(
        accept_handout(&h, &trust, &a.kem),
        Err(KeyError::Untrusted)
    ));
    // Relabelling a trusted signer onto the forged handout breaks the signature.
    let forged = Handout {
        signer: a.public.sign.clone(),
        ..h
    };
    assert!(matches!(
        accept_handout(&forged, &trust, &a.kem),
        Err(KeyError::Crypto(_))
    ));
}

/// Once a device is removed, its handouts are refused.
#[test]
fn handout_from_removed_device_is_rejected() {
    let (a, b) = (dev(), dev());
    let (_, rsign, mut list) = setup(&a);
    list.append(b.public.clone(), EntryState::Active, &a.sign);
    let h = make_handout(&ring(1), &a.public, &b.sign).remove(0);
    assert_eq!(
        accept_handout(&h, &list.verify(&rsign.public).unwrap(), &a.kem)
            .unwrap()
            .0,
        1
    );
    list.append(b.public.clone(), EntryState::Removed, &a.sign);
    list.verify(&rsign.public).unwrap();
    assert!(matches!(
        accept_handout(&h, &list.verify(&rsign.public).unwrap(), &a.kem),
        Err(KeyError::Removed)
    ));
}

/// Rotation hands the new epoch to active devices and recovery, never to a removed one.
#[test]
fn rotation_excludes_removed_device() {
    let (a, b) = (dev(), dev());
    let (rkem, rsign, mut list) = setup(&a);
    list.append(b.public.clone(), EntryState::Active, &a.sign);
    list.append(b.public.clone(), EntryState::Removed, &a.sign);
    let trust = list.verify(&rsign.public).unwrap();

    let (new_ring, handouts) = rotate(ring(1), &trust, &a.sign);
    assert_eq!(new_ring.current().unwrap().0, 2);
    let mut to: Vec<Uuid> = handouts.iter().map(|h| h.device).collect();
    to.sort();
    let mut want = vec![a.public.id, Uuid::nil()];
    want.sort();
    assert_eq!(to, want);
    assert!(handouts.iter().all(|h| h.epoch == 2));

    // Both recipients can open their copy, and it is the new epoch's key.
    let new_key = &new_ring.get(2).unwrap().0;
    for h in &handouts {
        let kem = if h.device.is_nil() { &rkem } else { &a.kem };
        let (epoch, key) = accept_handout(h, &trust, kem).unwrap();
        assert_eq!((epoch, &key.0), (2, new_key));
    }
}

/// After rotation the epoch keys still open old records, and a newly paired
/// device gets every epoch through its handouts.
#[test]
fn new_epoch_keys_opens_old_epochs() {
    let (a, c) = (dev(), dev());
    let (_, rsign, mut list) = setup(&a);
    let old = ring(1);
    let record = seal(old.get(1).unwrap(), b"nexum/v1/record", b"old row");

    let (keys, _) = rotate(old, &list.verify(&rsign.public).unwrap(), &a.sign);
    let opened = open(keys.get(1).unwrap(), b"nexum/v1/record", &record).unwrap();
    assert_eq!(opened.as_slice(), b"old row");
    assert!(matches!(keys.get(3), Err(KeyError::UnknownEpoch)));

    list.append(c.public.clone(), EntryState::Active, &a.sign);
    let trust = list.verify(&rsign.public).unwrap();
    let mut theirs = EpochKeys::default();
    for h in make_handout(&keys, &c.public, &a.sign) {
        let (epoch, key) = accept_handout(&h, &trust, &c.kem).unwrap();
        theirs.insert(epoch, key);
    }
    assert_eq!(
        theirs.epochs.keys().copied().collect::<Vec<_>>(),
        vec![1, 2]
    );
    let opened = open(theirs.get(1).unwrap(), b"nexum/v1/record", &record).unwrap();
    assert_eq!(opened.as_slice(), b"old row");
}

/// Entries signed by a stranger, by a removed device, or a genesis not
/// signed by the root, are refused; so is any tampering.
#[test]
fn trust_list_rejects_entry_added_by_unknown_key() {
    let (a, b, c) = (dev(), dev(), dev());
    let (_, rsign, list) = setup(&a);

    let mut stranger = list.clone();
    stranger.append(c.public.clone(), EntryState::Active, &b.sign);
    assert!(matches!(
        stranger.verify(&rsign.public),
        Err(KeyError::Untrusted)
    ));

    let mut removed = list.clone();
    removed.append(b.public.clone(), EntryState::Active, &a.sign);
    removed.append(b.public.clone(), EntryState::Removed, &a.sign);
    removed.append(c.public.clone(), EntryState::Active, &b.sign);
    assert!(matches!(
        removed.verify(&rsign.public),
        Err(KeyError::Removed)
    ));

    let other_root = SignKeyPair::generate();
    let rogue = TrustList::genesis(a.public.clone(), a.public.kem.clone(), &other_root);
    assert!(matches!(
        rogue.verify(&rsign.public),
        Err(KeyError::Untrusted)
    ));

    let mut tampered = list.clone();
    tampered.entries[0].device.kem = c.public.kem.clone();
    assert!(matches!(
        tampered.verify(&rsign.public),
        Err(KeyError::Crypto(_))
    ));
}

/// The recovery key can sign a new device into the list, which survives its serde form.
#[test]
fn recovery_can_add_a_device() {
    let (a, c) = (dev(), dev());
    let (_, rsign, mut list) = setup(&a);
    list.append(c.public.clone(), EntryState::Active, &rsign);
    let back: TrustList = serde_json::from_str(&serde_json::to_string(&list).unwrap()).unwrap();
    let trust = back.verify(&rsign.public).unwrap();
    // The recovered device is trusted to hand out keys.
    let h = make_handout(&ring(1), &a.public, &c.sign).remove(0);
    assert!(accept_handout(&h, &trust, &a.kem).is_ok());
}

/// A list older than the pin (a rollback that would undo a removal) is
/// refused; the same or a longer extension of the pinned history passes.
#[test]
fn older_trust_list_is_refused() {
    let (a, b) = (dev(), dev());
    let (_, rsign, mut list) = setup(&a);
    let old = list.clone();
    list.append(b.public.clone(), EntryState::Active, &a.sign);
    list.verify(&rsign.public).unwrap();
    let pin = list.pin();
    list.check_extends(&pin).unwrap();
    list.check_extends(&old.pin()).unwrap();
    // The truncated list is internally valid, so only the pin catches it.
    old.verify(&rsign.public).unwrap();
    assert!(matches!(old.check_extends(&pin), Err(KeyError::Rollback)));
}

/// A different list of the same length as the pin (the server swapped in a
/// fork, say one without a removal) is refused even though it verifies.
#[test]
fn forked_list_at_same_version_is_refused() {
    let (a, b, c) = (dev(), dev(), dev());
    let (_, rsign, base) = setup(&a);
    let (mut mine, mut fork) = (base.clone(), base);
    mine.append(b.public.clone(), EntryState::Active, &a.sign);
    fork.append(c.public.clone(), EntryState::Active, &a.sign);
    fork.verify(&rsign.public).unwrap();
    let pin = serde_json::from_str(&serde_json::to_string(&mine.pin()).unwrap()).unwrap();
    assert!(matches!(fork.check_extends(&pin), Err(KeyError::Forked)));
    // A longer fork is refused too.
    fork.append(b.public.clone(), EntryState::Active, &a.sign);
    assert!(matches!(fork.check_extends(&pin), Err(KeyError::Forked)));
}

/// An active device can't take the recovery slot: the nil-id entry must be
/// signed by and carry the root key.
#[test]
fn recovery_entry_signed_by_device_is_rejected() {
    let a = dev();
    let (rkem, rsign) = RecoveryKey::generate().keys();
    let mut list = TrustList {
        entries: Vec::new(),
        version: 0,
    };
    list.append(a.public.clone(), EntryState::Active, &rsign);
    let mut claimed = list.clone();
    let fake = DevicePublic {
        id: Uuid::nil(),
        kem: a.public.kem.clone(),
        sign: a.public.sign.clone(),
    };
    claimed.append(fake, EntryState::Active, &a.sign);
    assert!(matches!(
        claimed.verify(&rsign.public),
        Err(KeyError::BadChain)
    ));
    // Carrying the root key but signed by the device is refused as well.
    let real = DevicePublic {
        id: Uuid::nil(),
        kem: rkem.public.clone(),
        sign: rsign.public.clone(),
    };
    list.append(real, EntryState::Active, &a.sign);
    assert!(matches!(
        list.verify(&rsign.public),
        Err(KeyError::BadChain)
    ));
}

/// A device the server appended (signed with its own key) never makes it
/// into a `VerifiedTrust`; handouts and rotation accept only that type.
#[test]
fn server_appended_device_is_unusable() {
    let (a, s) = (dev(), dev());
    let (_, rsign, mut list) = setup(&a);
    list.append(s.public.clone(), EntryState::Active, &s.sign);
    assert!(matches!(
        list.verify(&rsign.public),
        Err(KeyError::Untrusted)
    ));
    // A trusted copy still lists only the real device.
    list.entries.pop();
    list.version -= 1;
    let trust = list.verify(&rsign.public).unwrap();
    assert_eq!(trust.active(), std::slice::from_ref(&a.public));
    assert_eq!(trust.recovery().sign, rsign.public);
}
