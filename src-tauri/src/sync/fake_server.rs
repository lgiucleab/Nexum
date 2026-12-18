//! In-memory sync server for tests (`cfg(test)` or the `fake-sync` feature).
//!
//! It enforces the same rules as the sync Worker's `UserSync` object in
//! `worker/src/user.ts` (the contract test runs one scenario
//! list against both). It holds many users at once, each reached through a
//! `FakeUser` handle that plays the part of a signed-in token, counts calls
//! per method, has a settable clock offset (for clock-skew tests) and exposes
//! every stored byte, so a test can check the server never sees plaintext.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use uuid::Uuid;

use super::SyncError;
use super::crypto::{DevicePublic, PairingNonce, SignPublic, Signature, verify};
use super::keys::{Handout, TrustList};
use super::records::RemoteRecord;
use super::transport::{
    DeviceRequest, PULL_MAX, PUSH_MAX, PullPage, PushResult, RequestState, SyncState, SyncTransport,
};

/// One user's rows (the tables of the real schema).
#[derive(Default)]
struct UserData {
    generation: i64,
    current_epoch: u32,
    /// id → (change number, record).
    records: HashMap<Uuid, (i64, RemoteRecord)>,
    trust: Option<TrustList>,
    devices: Vec<DeviceRequest>,
    /// (device, epoch) → handout.
    handouts: BTreeMap<(Uuid, u32), Handout>,
    recovery: Option<DevicePublic>,
    /// Queued prompt → the device that claimed it.
    claims: HashMap<Uuid, Uuid>,
    /// The account was deleted: the tombstone refuses every call but `account_delete`.
    deleted: bool,
    /// Device id → hex SHA-256 of its enrolled secret.
    secrets: HashMap<Uuid, String>,
}

/// Calls that need an enrolled device on a strict server (the Worker's `DEVICE_BOUND`).
const DEVICE_BOUND: [&str; 10] = [
    "push",
    "rotate",
    "wipe",
    "trust_put",
    "answer_device",
    "approve_device",
    "reject_device",
    "remove_device",
    "recovery_put",
    "queue_claim",
];

/// Hex SHA-256 of `text`.
fn sha256_hex(text: &str) -> String {
    aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, text.as_bytes())
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Device `id`'s signing key if its last trust-list entry is Active.
fn active_key(u: &UserData, id: Uuid) -> Option<SignPublic> {
    let mut key = None;
    for e in u.trust.iter().flat_map(|t| &t.entries) {
        if e.device.id == id {
            key = (e.state == super::keys::EntryState::Active).then(|| e.device.sign.clone());
        }
    }
    key
}

/// Everything the server stores.
#[derive(Default)]
struct Store {
    users: HashMap<String, UserData>,
    /// Global change-number sequence, like the Postgres one.
    seq: i64,
}

/// The fake server; share it with `Arc` and get per-user handles with `user`.
#[derive(Default)]
pub struct FakeServer {
    store: Mutex<Store>,
    calls: Mutex<HashMap<&'static str, usize>>,
    clock_offset_ms: AtomicI64,
    /// Writes need an enrolled device, as on the Worker.
    strict: bool,
}

impl FakeServer {
    /// An empty server.
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// A server that refuses writes from devices that aren't enrolled.
    pub fn strict() -> Arc<Self> {
        Arc::new(Self {
            strict: true,
            ..Self::default()
        })
    }

    /// A transport signed in as `user`.
    pub fn user(self: &Arc<Self>, user: &str) -> FakeUser {
        FakeUser {
            server: Arc::clone(self),
            user: user.to_string(),
            device: Mutex::new(None),
        }
    }

    /// The devices of `user` with an enrolled secret.
    pub fn enrolled(&self, user: &str) -> Vec<Uuid> {
        let store = self.store.lock().unwrap();
        store
            .users
            .get(user)
            .map(|u| u.secrets.keys().copied().collect())
            .unwrap_or_default()
    }

    /// How many times `method` (a trait method name) was called, all users.
    pub fn calls(&self, method: &str) -> usize {
        self.calls.lock().unwrap().get(method).copied().unwrap_or(0)
    }

    /// Shifts the server clock by `ms` (negative = behind the client).
    pub fn set_clock_offset(&self, ms: i64) {
        self.clock_offset_ms.store(ms, Ordering::SeqCst);
    }

    /// Every byte the server holds, all users: sealed records and the JSON of
    /// trust lists, requests, handouts and recovery publics.
    pub fn stored_bytes(&self) -> Vec<u8> {
        let store = self.store.lock().unwrap();
        let mut out = Vec::new();
        for u in store.users.values() {
            for (_, r) in u.records.values() {
                out.extend_from_slice(&r.sealed);
            }
            let json = serde_json::to_vec(&(&u.trust, &u.devices, &u.recovery))
                .expect("fake server state serializes");
            out.extend_from_slice(&json);
            for h in u.handouts.values() {
                out.extend_from_slice(&serde_json::to_vec(h).expect("handout serializes"));
            }
        }
        out
    }

    /// Server time in milliseconds, with the offset applied.
    fn now(&self) -> i64 {
        chrono::Utc::now().timestamp_millis() + self.clock_offset_ms.load(Ordering::SeqCst)
    }
}

/// A `SyncTransport` for one user of a `FakeServer`.
pub struct FakeUser {
    server: Arc<FakeServer>,
    user: String,
    /// The credentials `set_device` gave, checked on a strict server.
    device: Mutex<Option<(Uuid, String)>>,
}

impl FakeUser {
    /// Counts the call and runs `f` on this user's rows (created on first use)
    /// and the global sequence, under the store lock.
    fn with<T>(
        &self,
        method: &'static str,
        f: impl FnOnce(&mut UserData, &mut i64) -> Result<T, SyncError>,
    ) -> Result<T, SyncError> {
        *self.server.calls.lock().unwrap().entry(method).or_default() += 1;
        let mut store = self.server.store.lock().unwrap();
        let Store { users, seq } = &mut *store;
        let u = users.entry(self.user.clone()).or_default();
        if u.deleted && method != "account_delete" {
            return Err(SyncError::AccountDeleted);
        }
        if self.server.strict && DEVICE_BOUND.contains(&method) {
            let enrolled = self
                .device
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|(id, key)| {
                    active_key(u, *id).is_some()
                        && u.secrets.get(id).is_some_and(|h| *h == sha256_hex(key))
                });
            // The account's first list needs no device.
            let genesis = method == "trust_put" && u.trust.is_none();
            if !enrolled && !genesis {
                return Err(SyncError::Removed);
            }
        }
        f(u, seq)
    }
}

/// The request `id`, or a conflict if there is none (as in the SQL).
fn request(u: &mut UserData, id: Uuid) -> Result<&mut DeviceRequest, SyncError> {
    u.devices
        .iter_mut()
        .find(|r| r.id == id)
        .ok_or_else(|| SyncError::Conflict(format!("no pairing request {id}")))
}

/// The conflict raised when a request is not in the state a step needs.
fn wrong_state(r: &DeviceRequest) -> SyncError {
    SyncError::Conflict(format!("pairing request is {:?}", r.state))
}

#[async_trait]
impl SyncTransport for FakeUser {
    /// Same rules as `sync_push`.
    async fn push(
        &self,
        generation: i64,
        records: &[RemoteRecord],
    ) -> Result<PushResult, SyncError> {
        let now = self.server.now();
        self.with("push", |u, seq| {
            if records.len() > PUSH_MAX {
                return Err(SyncError::Invalid("push takes at most 200 records".into()));
            }
            if generation != u.generation {
                return Err(SyncError::Wiped);
            }
            let mut accepted = Vec::new();
            for r in records {
                if r.epoch != u.current_epoch {
                    continue;
                }
                if let Some((_, old)) = u.records.get(&r.id) {
                    if (old.deleted && !r.deleted) || r.updated_at < old.updated_at {
                        continue;
                    }
                    if r.updated_at == old.updated_at {
                        accepted.push(r.id); // idempotent: no write, no new change number
                        continue;
                    }
                }
                *seq += 1;
                u.records.insert(r.id, (*seq, r.clone()));
                accepted.push(r.id);
            }
            Ok(PushResult { now, accepted })
        })
    }

    /// Same rules as `sync_pull`.
    async fn pull(&self, after: i64, limit: u32) -> Result<PullPage, SyncError> {
        self.with("pull", |u, _| {
            let mut rows: Vec<_> = u.records.values().filter(|(s, _)| *s > after).collect();
            rows.sort_by_key(|(s, _)| *s);
            rows.truncate(limit.min(PULL_MAX) as usize);
            Ok(PullPage {
                generation: u.generation,
                cursor: rows.last().map_or(after, |(s, _)| *s),
                records: rows.into_iter().map(|(_, r)| r.clone()).collect(),
            })
        })
    }

    /// Same rules as `sync_rotate`.
    async fn rotate(
        &self,
        epoch: u32,
        handouts: &[Handout],
        recovery: &Handout,
    ) -> Result<(), SyncError> {
        self.with("rotate", |u, _| {
            if epoch != u.current_epoch + 1 {
                return Err(SyncError::Conflict(format!(
                    "epoch {epoch} is not {} + 1",
                    u.current_epoch
                )));
            }
            let mut devices = HashSet::new();
            let bad_handout = handouts
                .iter()
                .any(|h| h.epoch != epoch || h.device.is_nil() || !devices.insert(h.device));
            if bad_handout || recovery.epoch != epoch || !recovery.device.is_nil() {
                return Err(SyncError::Invalid("handouts must match the epoch".into()));
            }
            for h in handouts.iter().chain([recovery]) {
                u.handouts.insert((h.device, epoch), h.clone());
            }
            u.current_epoch = epoch;
            Ok(())
        })
    }

    /// Same rules as `sync_trust_get`.
    async fn trust_get(&self) -> Result<Option<TrustList>, SyncError> {
        self.with("trust_get", |u, _| Ok(u.trust.clone()))
    }

    /// Same rules as `sync_trust_put`.
    async fn trust_put(&self, expected_version: u64, list: &TrustList) -> Result<(), SyncError> {
        self.with("trust_put", |u, _| {
            let stored = u.trust.as_ref().map_or(0, |t| t.version);
            if stored != expected_version {
                return Err(SyncError::Conflict(format!(
                    "trust list is at version {stored}"
                )));
            }
            if list.version <= expected_version {
                return Err(SyncError::Invalid("trust list must grow".into()));
            }
            u.trust = Some(list.clone());
            Ok(())
        })
    }

    /// Same rules as `sync_device_request`.
    async fn request_device(
        &self,
        device: &DevicePublic,
        commitment: &[u8; 32],
    ) -> Result<Uuid, SyncError> {
        let created_at = self.server.now();
        self.with("request_device", |u, _| {
            let id = Uuid::now_v7();
            u.devices.push(DeviceRequest {
                id,
                device: device.clone(),
                commitment: *commitment,
                approver: None,
                approver_nonce: None,
                revealed_nonce: None,
                state: RequestState::Pending,
                created_at,
            });
            Ok(id)
        })
    }

    /// Same rules as `sync_device_answer`.
    async fn answer_device(
        &self,
        id: Uuid,
        approver: &SignPublic,
        nonce: &PairingNonce,
    ) -> Result<(), SyncError> {
        self.with("answer_device", |u, _| {
            let r = request(u, id)?;
            if r.state != RequestState::Pending {
                return Err(wrong_state(r));
            }
            r.approver = Some(approver.clone());
            r.approver_nonce = Some(nonce.clone());
            r.state = RequestState::Answered;
            Ok(())
        })
    }

    /// Same rules as `sync_device_reveal`.
    async fn reveal_device(&self, id: Uuid, nonce: &PairingNonce) -> Result<(), SyncError> {
        self.with("reveal_device", |u, _| {
            let r = request(u, id)?;
            if r.state != RequestState::Answered {
                return Err(wrong_state(r));
            }
            r.revealed_nonce = Some(nonce.clone());
            r.state = RequestState::Revealed;
            Ok(())
        })
    }

    /// Same rules as `sync_device_approve`.
    async fn approve_device(&self, id: Uuid, handouts: &[Handout]) -> Result<(), SyncError> {
        self.with("approve_device", |u, _| {
            let r = request(u, id)?;
            match r.state {
                RequestState::Approved => return Ok(()),
                RequestState::Revealed => {}
                _ => return Err(wrong_state(r)),
            }
            let device = r.device.id;
            let mut epochs = HashSet::new();
            if handouts
                .iter()
                .any(|h| h.device != device || !epochs.insert(h.epoch))
            {
                return Err(SyncError::Invalid(
                    "handouts must be for the requesting device, one per epoch".into(),
                ));
            }
            r.state = RequestState::Approved;
            for h in handouts {
                u.handouts.insert((device, h.epoch), h.clone());
            }
            Ok(())
        })
    }

    /// Same rules as `sync_device_reject`.
    async fn reject_device(&self, id: Uuid) -> Result<(), SyncError> {
        self.with("reject_device", |u, _| {
            let r = request(u, id)?;
            if r.state == RequestState::Approved {
                return Err(wrong_state(r));
            }
            r.state = RequestState::Rejected;
            Ok(())
        })
    }

    /// Same rules as `sync_device_remove`.
    async fn remove_device(&self, device: Uuid) -> Result<(), SyncError> {
        self.with("remove_device", |u, _| {
            if device.is_nil() {
                return Err(SyncError::Invalid(
                    "the recovery entry can't be removed".into(),
                ));
            }
            u.devices.retain(|r| r.device.id != device);
            u.handouts.retain(|(d, _), _| *d != device);
            u.secrets.remove(&device);
            Ok(())
        })
    }

    /// Same rules as `sync_devices`.
    async fn devices(&self) -> Result<Vec<DeviceRequest>, SyncError> {
        self.with("devices", |u, _| Ok(u.devices.clone()))
    }

    /// Same rules as `sync_handouts`.
    async fn handouts(&self, device: Uuid) -> Result<Vec<Handout>, SyncError> {
        self.with("handouts", |u, _| {
            Ok(u.handouts
                .iter()
                .filter(|((d, _), _)| *d == device)
                .map(|(_, h)| h.clone())
                .collect())
        })
    }

    /// Same rules as `sync_recovery_get`.
    async fn recovery_get(&self) -> Result<Option<DevicePublic>, SyncError> {
        self.with("recovery_get", |u, _| Ok(u.recovery.clone()))
    }

    /// Same rules as `sync_recovery_put`.
    async fn recovery_put(&self, public: &DevicePublic) -> Result<(), SyncError> {
        self.with("recovery_put", |u, _| {
            if !public.id.is_nil() {
                return Err(SyncError::Invalid("recovery id must be nil".into()));
            }
            u.recovery = Some(public.clone());
            Ok(())
        })
    }

    /// Same rules as `sync_state`.
    async fn state(&self) -> Result<SyncState, SyncError> {
        self.with("state", |u, _| {
            Ok(SyncState {
                generation: u.generation,
                current_epoch: u.current_epoch,
            })
        })
    }

    /// Same rules as `sync_wipe`: rows go, the counters stay (generation + 1).
    async fn wipe(&self) -> Result<(), SyncError> {
        self.with("wipe", |u, _| {
            *u = UserData {
                generation: u.generation + 1,
                current_epoch: u.current_epoch,
                ..UserData::default()
            };
            Ok(())
        })
    }

    /// Same rules as the Worker's `queue_claim` (minus the 30-day pruning).
    async fn queue_claim(&self, item: Uuid, device: Uuid) -> Result<bool, SyncError> {
        self.with("queue_claim", |u, _| {
            Ok(*u.claims.entry(item).or_insert(device) == device)
        })
    }

    /// Same rules as the Worker's `account_delete`: every row goes, the
    /// tombstone stays; idempotent.
    async fn account_delete(&self) -> Result<(), SyncError> {
        self.with("account_delete", |u, _| {
            *u = UserData {
                deleted: true,
                ..UserData::default()
            };
            Ok(())
        })
    }

    /// Same rules as `device_enroll` (here with the full hybrid signature).
    async fn enroll(&self, device: Uuid, hash: &str, sig: &Signature) -> Result<(), SyncError> {
        let msg = super::transport::enroll_message(device, hash);
        self.with("enroll", |u, _| {
            let key = active_key(u, device).ok_or(SyncError::Removed)?;
            verify(&key, msg.as_bytes(), sig).map_err(|_| SyncError::Removed)?;
            u.secrets.insert(device, hash.to_string());
            Ok(())
        })
    }

    /// `trust_put` let through by the recovery key's proof.
    async fn trust_put_recovered(
        &self,
        expected_version: u64,
        list: &TrustList,
        proof: &Signature,
    ) -> Result<(), SyncError> {
        let msg = super::transport::recovery_join_message(expected_version);
        self.with("trust_put_recovered", |u, _| {
            let rec = u.recovery.as_ref().ok_or(SyncError::Removed)?;
            verify(&rec.sign, msg.as_bytes(), proof).map_err(|_| SyncError::Removed)?;
            let stored = u.trust.as_ref().map_or(0, |t| t.version);
            if stored != expected_version {
                return Err(SyncError::Conflict(format!(
                    "trust list is at version {stored}"
                )));
            }
            if list.version <= expected_version {
                return Err(SyncError::Invalid("trust list must grow".into()));
            }
            u.trust = Some(list.clone());
            Ok(())
        })
    }

    /// Remembers the credentials for the strict check.
    fn set_device(&self, device: Option<(Uuid, String)>) {
        *self.device.lock().unwrap() = device;
    }
}
