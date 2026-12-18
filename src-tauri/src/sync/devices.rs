//! Device flows: first setup, pairing a new device, recovery, removal and
//! wiping. They build on `keys` (trust list, handouts, rotation) and the
//! pairing helpers in `crypto` (commit-then-reveal and the 8-digit code).
//!
//! Trust rules:
//! - A joining device trusts the list only once it holds an entry adding it,
//!   signed by the approver key the user confirmed with the code. Each entry
//!   signs the hash of everything before it, so that one signature
//!   authenticates the whole history, including the recovery root.
//! - Recovery derives the keys from the typed key and checks them against
//!   both the trust list and the stored recovery publics.
//! - Removal appends a signed "removed" entry and starts a new epoch whose
//!   key goes to the remaining devices and recovery only.
//!
//! Device private keys and epoch keys live in `sync_secrets` (SQLCipher);
//! the recovery key is never stored.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use rusqlite::{Connection, params};
use serde::Serialize;
use uuid::Uuid;

use super::SyncError;
use super::crypto::{
    DevicePublic, KemKeyPair, PairingNonce, RecoveryKey, SignKeyPair, SignPublic, SymKey,
    check_commitment, commitment, verification_code,
};
use super::engine::{DeviceKeys, KeyHandle};
use super::keys::{
    EntryState, EpochKeys, Handout, TrustList, VerifiedTrust, accept_handout, make_handout, rotate,
};
use super::transport::{
    DeviceRequest, RequestState, SyncTransport, enroll_message, recovery_join_message,
};
use super::{merge, outbox};
use crate::storage::Db;

/// `sync_secrets` rows that hold this device's keys.
const KEY_ROWS: [&str; 6] = [
    "device_id",
    "device_kem",
    "device_sign",
    "epochs",
    "trust_list",
    DEVICE_SECRET,
];

/// The `sync_secrets` row with this device's enrolled secret: the server
/// accepts writes only with it, so a removed device can't wipe or delete.
const DEVICE_SECRET: &str = "device_secret";

/// Where the joining device stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JoinStep {
    /// No existing device has answered yet.
    Waiting,
    /// Both devices can show the code; the user compares them.
    Code,
    /// The existing device approved; `join_finish` completes the join.
    Approved,
    /// The existing device rejected the request.
    Rejected,
}

/// What the joining device shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct JoinState {
    pub step: JoinStep,
    /// The 8-digit code, once an existing device answered.
    pub code: Option<String>,
}

/// A device waiting for approval, as an existing device sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Pending {
    /// The request id.
    pub id: Uuid,
    /// The code to compare, once the new device revealed its nonce.
    pub code: Option<String>,
    /// The revealed keys don't match what the new device committed to: the
    /// server changed them. Never approve.
    pub tampered: bool,
}

/// A trusted device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub id: Uuid,
    pub this_device: bool,
    /// What the user named it (`sync::names`); filled in by the command.
    pub name: Option<String>,
}

/// The joining side's state between requests (memory only: a restart starts
/// the pairing over).
struct Joining {
    request: Uuid,
    public: DevicePublic,
    kem: KemKeyPair,
    sign: SignKeyPair,
    nonce: PairingNonce,
    /// The approver key the code was computed with, once revealed.
    approver: Option<SignPublic>,
}

/// Device flows for one local database and one signed-in user.
pub struct Devices {
    db: Arc<Db>,
    transport: Arc<dyn SyncTransport>,
    keys: KeyHandle,
    /// The recovery key between `setup` and `setup_confirm`.
    // shortcut: memory only, so a restart before confirming loses the chance
    // to show it again; persist it encrypted if users hit that.
    pending_recovery: Mutex<Option<RecoveryKey>>,
    joining: Mutex<Option<Joining>>,
    /// Requests this device answered, with the nonce it sent.
    answered: Mutex<HashMap<Uuid, PairingNonce>>,
}

/// Locks a mutex, ignoring poisoning (the data stays usable).
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

/// Fresh device key pairs and their public identity.
fn identity() -> (DevicePublic, KemKeyPair, SignKeyPair) {
    let kem = KemKeyPair::generate();
    let sign = SignKeyPair::generate();
    let public = DevicePublic {
        id: Uuid::now_v7(),
        kem: kem.public.clone(),
        sign: sign.public.clone(),
    };
    (public, kem, sign)
}

/// A copy of `keys` (`EpochKeys` isn't `Clone`, so a key never copies by accident).
fn copy_epochs(keys: &EpochKeys) -> EpochKeys {
    let mut out = EpochKeys::default();
    for (e, k) in &keys.epochs {
        out.insert(*e, SymKey(k.0));
    }
    out
}

/// The recovery entry's signing key: the root the list is verified against.
fn list_root(list: &TrustList) -> Option<SignPublic> {
    list.entries
        .iter()
        .find(|e| e.device.id.is_nil() && e.state == EntryState::Active)
        .map(|e| e.device.sign.clone())
}

/// Splits rotation handouts into device ones and the recovery one.
fn split_recovery(mut handouts: Vec<Handout>) -> Result<(Vec<Handout>, Handout), SyncError> {
    let at = handouts
        .iter()
        .position(|h| h.device.is_nil())
        .ok_or_else(|| SyncError::Invalid("no recovery handout".into()))?;
    let rec = handouts.remove(at);
    Ok((handouts, rec))
}

/// Writes secret `name` inside a transaction.
fn put(c: &Connection, name: &str, value: &[u8]) -> rusqlite::Result<()> {
    c.execute(
        "INSERT OR REPLACE INTO sync_secrets (name, value) VALUES (?1, ?2)",
        params![name, value],
    )?;
    Ok(())
}

/// Epoch keys as `epoch (4 bytes, big-endian) || key (32)` repeated.
fn epochs_bytes(e: &EpochKeys) -> zeroize::Zeroizing<Vec<u8>> {
    let mut out = zeroize::Zeroizing::new(Vec::with_capacity(e.epochs.len() * 36));
    for (n, k) in &e.epochs {
        out.extend_from_slice(&n.to_be_bytes());
        out.extend_from_slice(&k.0);
    }
    out
}

/// Reads `epochs_bytes` back.
fn epochs_from(b: &[u8]) -> Result<EpochKeys, SyncError> {
    if !b.len().is_multiple_of(36) {
        return Err(SyncError::Invalid("stored epoch keys are damaged".into()));
    }
    let mut out = EpochKeys::default();
    for chunk in b.chunks(36) {
        let n = u32::from_be_bytes(chunk[..4].try_into().expect("4 bytes"));
        out.insert(
            n,
            SymKey::from_bytes(&chunk[4..]).map_err(|_| SyncError::Untrusted)?,
        );
    }
    Ok(out)
}

impl Devices {
    /// Flows over `db` and `transport`, sharing the key slot with the engine.
    pub fn new(db: Arc<Db>, transport: Arc<dyn SyncTransport>, keys: KeyHandle) -> Self {
        Self {
            db,
            transport,
            keys,
            pending_recovery: Mutex::new(None),
            joining: Mutex::new(None),
            answered: Mutex::new(HashMap::new()),
        }
    }

    /// Loads stored keys into the key slot. `false` = this device isn't set up.
    pub fn load(&self) -> Result<bool, SyncError> {
        let get = |n: &str| super::secret_get(&self.db, n);
        let (Some(id), Some(kem), Some(sign), Some(epochs), Some(list)) = (
            get("device_id")?,
            get("device_kem")?,
            get("device_sign")?,
            get("epochs")?,
            get("trust_list")?,
        ) else {
            return Ok(false);
        };
        let bad = |_| SyncError::Invalid("stored device keys are damaged".into());
        let list: TrustList = serde_json::from_slice(&list).map_err(|_| bad(()))?;
        let root = list_root(&list).ok_or_else(|| bad(()))?;
        let trust = list.verify(&root).map_err(|_| SyncError::Untrusted)?;
        let keys = DeviceKeys {
            device_id: Uuid::from_slice(&id).map_err(|_| bad(()))?,
            kem: KemKeyPair::from_bytes(&kem).map_err(|_| bad(()))?,
            sign: SignKeyPair::from_bytes(&sign).map_err(|_| bad(()))?,
            epochs: epochs_from(&epochs)?,
            trust,
            pin: list.pin(),
        };
        let device_id = keys.device_id;
        *self.keys.write().unwrap_or_else(|p| p.into_inner()) = Some(keys);
        if let Some(secret) = get(DEVICE_SECRET)? {
            let secret = String::from_utf8(secret).map_err(|_| bad(()))?;
            self.transport.set_device(Some((device_id, secret)));
        }
        Ok(true)
    }

    /// Registers a new random secret for device `id` with the server, signed
    /// by its own key (it must already be Active in the trust list), stores
    /// it and sends it with every later call.
    async fn enroll_as(&self, id: Uuid, sign: &SignKeyPair) -> Result<(), SyncError> {
        let mut raw = [0u8; 32];
        aws_lc_rs::rand::fill(&mut raw).map_err(|_| SyncError::Invalid("no randomness".into()))?;
        let secret = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, raw);
        let hash: String = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, secret.as_bytes())
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let sig = sign.sign(enroll_message(id, &hash).as_bytes());
        self.transport.enroll(id, &hash, &sig).await?;
        super::secret_put(&self.db, DEVICE_SECRET, secret.as_bytes())?;
        self.transport.set_device(Some((id, secret)));
        Ok(())
    }

    /// Enrolls a device that was set up before writes were bound to devices
    /// (it has keys but no secret). Does nothing otherwise.
    pub async fn ensure_enrolled(&self) -> Result<(), SyncError> {
        if super::secret_get(&self.db, DEVICE_SECRET)?.is_some() {
            return Ok(());
        }
        let Ok((id, seed)) = self.with_keys(|k| (k.device_id, k.sign.to_bytes())) else {
            return Ok(());
        };
        let sign = SignKeyPair::from_bytes(&seed)
            .map_err(|_| SyncError::Invalid("stored device keys are damaged".into()))?;
        self.enroll_as(id, &sign).await
    }

    /// Runs `f` on this device's keys; `Invalid` if sync isn't set up here.
    fn with_keys<T>(&self, f: impl FnOnce(&DeviceKeys) -> T) -> Result<T, SyncError> {
        let g = self.keys.read().unwrap_or_else(|p| p.into_inner());
        g.as_ref()
            .map(f)
            .ok_or_else(|| SyncError::Invalid("sync is not set up on this device".into()))
    }

    /// Stores `keys` with the list they were verified from, puts them in the
    /// key slot, and starts pulling from the server's current generation.
    fn activate(
        &self,
        keys: DeviceKeys,
        list: &TrustList,
        generation: i64,
    ) -> Result<(), SyncError> {
        let list_json = serde_json::to_vec(list).map_err(|e| SyncError::Invalid(e.to_string()))?;
        self.db.tx(|c| {
            put(c, "device_id", keys.device_id.as_bytes())?;
            put(c, "device_kem", &keys.kem.to_bytes())?;
            put(c, "device_sign", &keys.sign.to_bytes())?;
            put(c, "epochs", &epochs_bytes(&keys.epochs))?;
            put(c, "trust_list", &list_json)?;
            c.execute(
                "INSERT OR REPLACE INTO sync_state (key, value) VALUES ('generation', ?1)",
                [generation.to_string()],
            )?;
            c.execute("DELETE FROM sync_state WHERE key = 'cursor'", [])?;
            Ok(())
        })?;
        *self.keys.write().unwrap_or_else(|p| p.into_inner()) = Some(keys);
        Ok(())
    }

    /// Saves the current key slot (after a trust or epoch change).
    fn save(&self, list: &TrustList) -> Result<(), SyncError> {
        let list_json = serde_json::to_vec(list).map_err(|e| SyncError::Invalid(e.to_string()))?;
        let epochs = self.with_keys(|k| epochs_bytes(&k.epochs))?;
        self.db.tx(|c| {
            put(c, "epochs", &epochs)?;
            put(c, "trust_list", &list_json)
        })?;
        Ok(())
    }

    /// Turns change capture on. A first device queues all its data; a
    /// joining one remembers its own ids so the merge screen can pair them
    /// with synced ones (its data uploads when the merge finishes).
    fn enable(&self, first_device: bool) -> Result<(), SyncError> {
        self.db.tx(|c| {
            outbox::set_enabled(c, true)?;
            if first_device {
                merge::enqueue_existing(c)
            } else {
                merge::mark_local(c)
            }
        })?;
        Ok(())
    }

    /// Fails unless this device has no sync keys yet.
    fn require_unset(&self) -> Result<(), SyncError> {
        if self
            .keys
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .is_some()
        {
            return Err(SyncError::Conflict("this device is already set up".into()));
        }
        Ok(())
    }

    // ---------------------------------------------------------------- setup

    /// First device of the account: makes the trust list, the recovery key and
    /// the first epoch, and returns the recovery key text (shown once). Sync
    /// starts after `setup_confirm`. `Conflict` if the account already has
    /// sync data (the user joins or recovers instead).
    pub async fn setup(&self) -> Result<String, SyncError> {
        self.require_unset()?;
        let st = self.transport.state().await?;
        if self.transport.trust_get().await?.is_some() {
            return Err(SyncError::Conflict(
                "the account already has sync data".into(),
            ));
        }
        let (public, kem, sign) = identity();
        let rk = RecoveryKey::generate();
        let (rkem, rsign) = rk.keys();
        let list = TrustList::genesis(public.clone(), rkem.public.clone(), &rsign);
        let trust = list
            .verify(&rsign.public)
            .map_err(|_| SyncError::Untrusted)?;
        self.transport.trust_put(0, &list).await?;
        // Enrolled before the writes that follow need it.
        self.enroll_as(public.id, &sign).await?;
        self.transport.recovery_put(trust.recovery()).await?;
        // The epoch number continues after a wipe, so old writes stay refused.
        let epoch = st.current_epoch + 1;
        let mut epochs = EpochKeys::default();
        epochs.insert(epoch, SymKey::generate());
        let mine = make_handout(&epochs, &public, &sign);
        let rec = make_handout(&epochs, trust.recovery(), &sign).remove(0);
        self.transport.rotate(epoch, &mine, &rec).await?;
        let text = rk.encode();
        self.activate(
            DeviceKeys {
                device_id: public.id,
                kem,
                sign,
                epochs,
                trust,
                pin: list.pin(),
            },
            &list,
            st.generation,
        )?;
        *lock(&self.pending_recovery) = Some(rk);
        Ok(text)
    }

    /// The user typed the recovery key's last group back: sync starts.
    pub fn setup_confirm(&self, last_group: &str) -> Result<(), SyncError> {
        let mut pending = lock(&self.pending_recovery);
        let text = pending
            .as_ref()
            .ok_or_else(|| SyncError::Invalid("no recovery key to confirm".into()))?
            .encode();
        let last = text.rsplit('-').next().unwrap_or_default();
        if !last.eq_ignore_ascii_case(last_group.trim()) {
            return Err(SyncError::WrongRecoveryKey);
        }
        *pending = None;
        self.enable(true)
    }

    // ------------------------------------------------------ joining device

    /// Posts this device as pending (its keys and a commitment to its nonce).
    pub async fn join_request(&self) -> Result<(), SyncError> {
        self.require_unset()?;
        let (public, kem, sign) = identity();
        let nonce = PairingNonce::generate();
        let request = self
            .transport
            .request_device(&public, &commitment(&public, &nonce))
            .await?;
        *lock(&self.joining) = Some(Joining {
            request,
            public,
            kem,
            sign,
            nonce,
            approver: None,
        });
        Ok(())
    }

    /// This device's request on the server.
    async fn request(&self, id: Uuid) -> Result<DeviceRequest, SyncError> {
        self.transport
            .devices()
            .await?
            .into_iter()
            .find(|r| r.id == id)
            .ok_or_else(|| SyncError::Invalid("pairing request not found".into()))
    }

    /// Where the join stands. Once an existing device answered, reveals this
    /// device's nonce and returns the code to compare.
    pub async fn join_poll(&self) -> Result<JoinState, SyncError> {
        let id = lock(&self.joining)
            .as_ref()
            .map(|j| j.request)
            .ok_or_else(|| SyncError::Invalid("no join in progress".into()))?;
        let req = self.request(id).await?;
        let step = match req.state {
            RequestState::Pending => {
                return Ok(JoinState {
                    step: JoinStep::Waiting,
                    code: None,
                });
            }
            RequestState::Rejected => {
                return Ok(JoinState {
                    step: JoinStep::Rejected,
                    code: None,
                });
            }
            RequestState::Answered | RequestState::Revealed => JoinStep::Code,
            RequestState::Approved => JoinStep::Approved,
        };
        let (Some(approver), Some(their)) = (req.approver.clone(), req.approver_nonce.clone())
        else {
            return Err(SyncError::Server(
                "answered request without approver".into(),
            ));
        };
        let (nonce, reveal) = {
            let mut j = lock(&self.joining);
            let j = j
                .as_mut()
                .ok_or_else(|| SyncError::Invalid("no join in progress".into()))?;
            // The code binds the approver key we revealed to; a later swap is refused.
            match &j.approver {
                Some(a) if a != &approver => return Err(SyncError::Untrusted),
                Some(_) => (j.nonce.clone(), false),
                None => {
                    j.approver = Some(approver.clone());
                    (j.nonce.clone(), true)
                }
            }
        };
        if reveal && req.state == RequestState::Answered {
            self.transport.reveal_device(id, &nonce).await?;
        }
        let code = lock(&self.joining)
            .as_ref()
            .map(|j| verification_code(&j.public, &approver, &j.nonce, &their));
        Ok(JoinState { step, code })
    }

    /// The user confirmed the codes matched and the request is approved:
    /// accepts the trust list and the epoch keys, and starts syncing.
    pub async fn join_finish(&self) -> Result<(), SyncError> {
        let (id, me, approver) = {
            let j = lock(&self.joining);
            let j = j
                .as_ref()
                .ok_or_else(|| SyncError::Invalid("no join in progress".into()))?;
            (j.request, j.public.clone(), j.approver.clone())
        };
        let approver = approver.ok_or_else(|| SyncError::Invalid("no code shown yet".into()))?;
        if self.request(id).await?.state != RequestState::Approved {
            return Err(SyncError::Conflict("not approved yet".into()));
        }
        let list = self
            .transport
            .trust_get()
            .await?
            .ok_or(SyncError::Untrusted)?;
        // The entry adding this device must be signed by the confirmed key;
        // it signs the chain hash, so the whole list (and root) is authentic.
        let bound = list
            .entries
            .iter()
            .any(|e| e.device == me && e.state == EntryState::Active && e.added_by == approver);
        let root = list_root(&list).ok_or(SyncError::Untrusted)?;
        let trust = list.verify(&root).map_err(|_| SyncError::Untrusted)?;
        if !bound || !trust.active().iter().any(|d| d == &me) {
            return Err(SyncError::Untrusted);
        }
        let j = lock(&self.joining)
            .take()
            .ok_or_else(|| SyncError::Invalid("no join in progress".into()))?;
        let mut epochs = EpochKeys::default();
        for h in self.transport.handouts(me.id).await? {
            let (e, k) = accept_handout(&h, &trust, &j.kem).map_err(|_| SyncError::Untrusted)?;
            epochs.insert(e, k);
        }
        if epochs.current().is_none() {
            return Err(SyncError::Untrusted);
        }
        // Active in the list now, so the server takes its own signature.
        self.enroll_as(me.id, &j.sign).await?;
        let generation = self.transport.state().await?.generation;
        self.activate(
            DeviceKeys {
                device_id: me.id,
                kem: j.kem,
                sign: j.sign,
                epochs,
                trust,
                pin: list.pin(),
            },
            &list,
            generation,
        )?;
        self.enable(false)
    }

    // ---------------------------------------------------- approving device

    /// Requests waiting for this device. New ones are answered (this
    /// device's signing key and a nonce); revealed ones get their code.
    pub async fn pending(&self) -> Result<Vec<Pending>, SyncError> {
        let me = self.with_keys(|k| k.sign.public.clone())?;
        let mut out = Vec::new();
        for r in self.transport.devices().await? {
            match r.state {
                RequestState::Pending => {
                    let nonce = PairingNonce::generate();
                    match self.transport.answer_device(r.id, &me, &nonce).await {
                        Ok(()) => {
                            lock(&self.answered).insert(r.id, nonce);
                            out.push(Pending {
                                id: r.id,
                                code: None,
                                tampered: false,
                            });
                        }
                        // Another device answered first; it handles this one.
                        Err(SyncError::Conflict(_)) => {}
                        Err(e) => return Err(e),
                    }
                }
                RequestState::Answered | RequestState::Revealed
                    if r.approver.as_ref() == Some(&me) =>
                {
                    let Some(ours) = lock(&self.answered).get(&r.id).cloned() else {
                        continue; // answered before a restart: the joiner starts again
                    };
                    let (code, tampered) = match &r.revealed_nonce {
                        None => (None, false),
                        Some(n) => match check_commitment(&r.device, n, &r.commitment) {
                            Ok(()) => (Some(verification_code(&r.device, &me, n, &ours)), false),
                            Err(_) => (None, true),
                        },
                    };
                    out.push(Pending {
                        id: r.id,
                        code,
                        tampered,
                    });
                }
                _ => {}
            }
        }
        Ok(out)
    }

    /// The server's trust list, checked against this device's pin and root.
    async fn fresh_trust(&self) -> Result<(TrustList, VerifiedTrust), SyncError> {
        let list = self
            .transport
            .trust_get()
            .await?
            .ok_or(SyncError::Untrusted)?;
        let (pin, root) = self.with_keys(|k| (k.pin.clone(), k.trust.recovery().sign.clone()))?;
        list.check_extends(&pin).map_err(|_| SyncError::Untrusted)?;
        let trust = list.verify(&root).map_err(|_| SyncError::Untrusted)?;
        Ok((list, trust))
    }

    /// Appends an entry made by `change` and stores the list, retrying once
    /// if another device stored a newer list in between.
    async fn append_trust(
        &self,
        change: impl Fn(&mut TrustList, &VerifiedTrust, &DeviceKeys) -> Result<bool, SyncError>,
    ) -> Result<(TrustList, VerifiedTrust), SyncError> {
        for attempt in 0..2 {
            let (mut list, trust) = self.fresh_trust().await?;
            let before = list.version;
            if !self.with_keys(|k| change(&mut list, &trust, k))?? {
                return Ok((list, trust));
            }
            match self.transport.trust_put(before, &list).await {
                Ok(()) => {
                    let root = trust.recovery().sign.clone();
                    let trust = list.verify(&root).map_err(|_| SyncError::Untrusted)?;
                    return Ok((list, trust));
                }
                Err(SyncError::Conflict(_)) if attempt == 0 => continue,
                Err(e) => return Err(e),
            }
        }
        unreachable!("the loop returns on its second attempt")
    }

    /// Updates the key slot's trust and pin from `list`, and saves.
    fn adopt(&self, list: &TrustList, trust: VerifiedTrust) -> Result<(), SyncError> {
        {
            let mut g = self.keys.write().unwrap_or_else(|p| p.into_inner());
            let k = g
                .as_mut()
                .ok_or_else(|| SyncError::Invalid("sync is not set up on this device".into()))?;
            k.trust = trust;
            k.pin = list.pin();
        }
        self.save(list)
    }

    /// Approves request `id` after the user compared the codes: signs the
    /// device into the trust list and hands it every epoch key. Approving an
    /// approved request does nothing.
    pub async fn approve(&self, id: Uuid) -> Result<(), SyncError> {
        let req = self.request(id).await?;
        if req.state == RequestState::Approved {
            return Ok(());
        }
        let me = self.with_keys(|k| k.sign.public.clone())?;
        let ours = lock(&self.answered).get(&id).cloned();
        let (Some(_), Some(n), RequestState::Revealed) = (ours, &req.revealed_nonce, req.state)
        else {
            return Err(SyncError::Conflict("no code to compare yet".into()));
        };
        if req.approver.as_ref() != Some(&me) {
            return Err(SyncError::Conflict("another device answered".into()));
        }
        check_commitment(&req.device, n, &req.commitment).map_err(|_| SyncError::CodeMismatch)?;
        let device = req.device.clone();
        let (list, trust) = self
            .append_trust(|list, trust, k| {
                if trust.active().iter().any(|d| d.id == device.id) {
                    return Ok(false);
                }
                list.append(device.clone(), EntryState::Active, &k.sign);
                Ok(true)
            })
            .await?;
        let handouts = self.with_keys(|k| make_handout(&k.epochs, &device, &k.sign))?;
        self.transport.approve_device(id, &handouts).await?;
        lock(&self.answered).remove(&id);
        self.adopt(&list, trust)
    }

    /// Rejects request `id`.
    pub async fn reject(&self, id: Uuid) -> Result<(), SyncError> {
        self.transport.reject_device(id).await?;
        lock(&self.answered).remove(&id);
        Ok(())
    }

    // -------------------------------------------------------------- recovery

    /// Joins with the recovery key, when no device is left to approve. The
    /// derived publics must match the trust list and the stored recovery row.
    pub async fn recover(&self, text: &str) -> Result<(), SyncError> {
        self.require_unset()?;
        let rk = RecoveryKey::parse(text).map_err(|_| SyncError::WrongRecoveryKey)?;
        let (rkem, rsign) = rk.keys();
        let mut list = self
            .transport
            .trust_get()
            .await?
            .ok_or_else(|| SyncError::Invalid("the account has no sync data".into()))?;
        // A list that doesn't verify under this root was made with another key.
        let trust = list
            .verify(&rsign.public)
            .map_err(|_| SyncError::WrongRecoveryKey)?;
        let stored = self.transport.recovery_get().await?;
        let derived = DevicePublic {
            id: Uuid::nil(),
            kem: rkem.public.clone(),
            sign: rsign.public.clone(),
        };
        if trust.recovery() != &derived || stored.as_ref() != Some(&derived) {
            return Err(SyncError::Untrusted);
        }
        let mut epochs = EpochKeys::default();
        for h in self.transport.handouts(Uuid::nil()).await? {
            let (e, k) = accept_handout(&h, &trust, &rkem).map_err(|_| SyncError::Untrusted)?;
            epochs.insert(e, k);
        }
        let (public, kem, sign) = identity();
        let before = list.version;
        list.append(public.clone(), EntryState::Active, &rsign);
        // Not enrolled yet: the recovery key vouches for this write.
        let proof = rsign.sign(recovery_join_message(before).as_bytes());
        self.transport
            .trust_put_recovered(before, &list, &proof)
            .await?;
        self.enroll_as(public.id, &sign).await?;
        let trust = list
            .verify(&rsign.public)
            .map_err(|_| SyncError::Untrusted)?;
        let generation = self.transport.state().await?.generation;
        self.activate(
            DeviceKeys {
                device_id: public.id,
                kem,
                sign,
                epochs,
                trust,
                pin: list.pin(),
            },
            &list,
            generation,
        )?;
        self.enable(false)
    }

    // --------------------------------------------------------- device list

    /// The trusted devices, from the server's (verified) list.
    pub async fn list(&self) -> Result<Vec<DeviceInfo>, SyncError> {
        let (list, trust) = self.fresh_trust().await?;
        let me = self.with_keys(|k| k.device_id)?;
        let out = trust
            .active()
            .iter()
            .map(|d| DeviceInfo {
                id: d.id,
                this_device: d.id == me,
                name: None,
            })
            .collect();
        self.adopt(&list, trust)?;
        Ok(out)
    }

    /// Fetches handouts addressed to this device for epochs it lacks.
    async fn catch_up(&self) -> Result<(), SyncError> {
        let me = self.with_keys(|k| k.device_id)?;
        let handouts = self.transport.handouts(me).await?;
        let mut g = self.keys.write().unwrap_or_else(|p| p.into_inner());
        let Some(k) = g.as_mut() else { return Ok(()) };
        for h in handouts {
            if k.epochs.get(h.epoch).is_err() {
                let (e, key) =
                    accept_handout(&h, &k.trust, &k.kem).map_err(|_| SyncError::Untrusted)?;
                k.epochs.insert(e, key);
            }
        }
        Ok(())
    }

    /// Removes device `id`: a signed "removed" entry, then a new epoch whose
    /// key only the remaining devices and recovery get, so `id` can no longer
    /// read new data or write.
    pub async fn remove(&self, id: Uuid) -> Result<(), SyncError> {
        if self.with_keys(|k| k.device_id)? == id {
            return Err(SyncError::Invalid("a device can't remove itself".into()));
        }
        self.catch_up().await?;
        let (list, trust) = self
            .append_trust(|list, trust, k| {
                let Some(d) = trust.active().iter().find(|d| d.id == id) else {
                    return Err(SyncError::Invalid("unknown device".into()));
                };
                list.append(d.clone(), EntryState::Removed, &k.sign);
                Ok(true)
            })
            .await?;
        let (epochs, handouts) =
            self.with_keys(|k| rotate(copy_epochs(&k.epochs), &trust, &k.sign))?;
        let epoch = epochs.current().map(|(e, _)| e).unwrap_or(1);
        let (devs, rec) = split_recovery(handouts)?;
        self.transport.rotate(epoch, &devs, &rec).await?;
        self.transport.remove_device(id).await?;
        {
            let mut g = self.keys.write().unwrap_or_else(|p| p.into_inner());
            if let Some(k) = g.as_mut() {
                k.epochs = epochs;
            }
        }
        self.adopt(&list, trust)
    }

    // ----------------------------------------------------------------- wipe

    /// Deletes every synced row on the server and forgets this device's keys.
    /// Local data stays; `setup` starts again.
    pub async fn wipe(&self) -> Result<(), SyncError> {
        self.transport.wipe().await?;
        self.forget()
    }

    /// After a wipe seen elsewhere: forgets the old keys and sets up anew.
    pub async fn start_again(&self) -> Result<String, SyncError> {
        self.forget()?;
        self.setup().await
    }

    /// Drops the local keys, the queue and the sync cursor; capture stops.
    /// Public for the account checks in `commands` and their tests.
    pub fn forget(&self) -> Result<(), SyncError> {
        self.db.tx(|c| {
            for name in KEY_ROWS {
                c.execute("DELETE FROM sync_secrets WHERE name = ?1", [name])?;
            }
            c.execute("DELETE FROM sync_outbox", [])?;
            c.execute(
                "DELETE FROM sync_state WHERE key IN ('cursor', 'generation')",
                [],
            )?;
            outbox::set_enabled(c, false)
        })?;
        *self.keys.write().unwrap_or_else(|p| p.into_inner()) = None;
        *lock(&self.pending_recovery) = None;
        self.transport.set_device(None);
        Ok(())
    }
}

/// Ties this device's sync keys to Nexum account `sub` (`sync_state` key
/// `account`). Returns `true`, storing nothing, when this device holds keys
/// of another or an unknown account (keys from before binding existed): the
/// caller must `forget` them, so they never encrypt into this account, then
/// bind again. Without keys it just stores `sub`.
pub fn bind_account(db: &Db, sub: &str) -> Result<bool, SyncError> {
    Ok(db.tx(|c| {
        use rusqlite::OptionalExtension;
        let old: Option<String> = c
            .query_row(
                "SELECT value FROM sync_state WHERE key = 'account'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if old.as_deref() == Some(sub) {
            return Ok(false);
        }
        let mut has_keys = false;
        for name in KEY_ROWS {
            has_keys |= c
                .query_row("SELECT 1 FROM sync_secrets WHERE name = ?1", [name], |_| {
                    Ok(())
                })
                .optional()?
                .is_some();
        }
        if has_keys {
            return Ok(true);
        }
        c.execute(
            "INSERT OR REPLACE INTO sync_state (key, value) VALUES ('account', ?1)",
            [sub],
        )?;
        Ok(false)
    })?)
}
