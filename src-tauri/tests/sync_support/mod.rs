//! Helpers shared by the sync engine tests: a transport whose push can
//! misbehave, and devices of one user built from real trust lists, handouts
//! and epoch keys on one `FakeServer`.

// Each test crate uses only some of these helpers.
#![allow(dead_code)]

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, RwLock};

use async_trait::async_trait;
use nexum_lib::adapters::ClientKind;
use nexum_lib::sessions::{self, NewSession};
use nexum_lib::storage::Db;
use nexum_lib::sync::SyncError;
use nexum_lib::sync::crypto::{
    DevicePublic, KemKeyPair, PairingNonce, RecoveryKey, SignKeyPair, SignPublic, Signature, SymKey,
};
use nexum_lib::sync::engine::{DeviceKeys, Engine, KeyHandle, RecordingSink, SinkEvent};
use nexum_lib::sync::fake_server::{FakeServer, FakeUser};
use nexum_lib::sync::keys::{
    EntryState, EpochKeys, Handout, TrustList, VerifiedTrust, make_handout,
};
use nexum_lib::sync::outbox;
use nexum_lib::sync::records::RemoteRecord;
use nexum_lib::sync::transport::{DeviceRequest, PullPage, PushResult, SyncState, SyncTransport};
use nexum_lib::{accounts, projects};
use uuid::Uuid;

pub const KEY: [u8; 32] = [7; 32];

// ------------------------------------------------------------ test transport

/// What `Flaky::push` does next.
pub const NORMAL: u8 = 0;
/// Forward the push, then lose the reply (a crash or cut connection).
pub const LOSE_REPLY_ONCE: u8 = 1;
/// Refuse the whole batch, as an HTTP 400 does.
pub const INVALID: u8 = 2;

/// Answer `account_delete` as an HTTP 500 does.
pub const SERVER_ERROR: u8 = 3;

/// A `FakeUser` whose `push` (or `account_delete`) can misbehave; every other call is forwarded.
pub struct Flaky {
    pub inner: FakeUser,
    pub mode: AtomicU8,
}

#[async_trait]
impl SyncTransport for Flaky {
    async fn push(
        &self,
        generation: i64,
        records: &[RemoteRecord],
    ) -> Result<PushResult, SyncError> {
        match self.mode.load(Ordering::SeqCst) {
            LOSE_REPLY_ONCE => {
                self.mode.store(NORMAL, Ordering::SeqCst);
                self.inner.push(generation, records).await?;
                Err(SyncError::Network("connection reset".into()))
            }
            INVALID => Err(SyncError::Invalid("sync_push: bad batch".into())),
            _ => self.inner.push(generation, records).await,
        }
    }
    async fn pull(&self, after: i64, limit: u32) -> Result<PullPage, SyncError> {
        self.inner.pull(after, limit).await
    }
    async fn rotate(&self, epoch: u32, h: &[Handout], r: &Handout) -> Result<(), SyncError> {
        self.inner.rotate(epoch, h, r).await
    }
    async fn trust_get(&self) -> Result<Option<TrustList>, SyncError> {
        self.inner.trust_get().await
    }
    async fn trust_put(&self, v: u64, l: &TrustList) -> Result<(), SyncError> {
        self.inner.trust_put(v, l).await
    }
    async fn request_device(&self, d: &DevicePublic, c: &[u8; 32]) -> Result<Uuid, SyncError> {
        self.inner.request_device(d, c).await
    }
    async fn answer_device(
        &self,
        r: Uuid,
        a: &SignPublic,
        n: &PairingNonce,
    ) -> Result<(), SyncError> {
        self.inner.answer_device(r, a, n).await
    }
    async fn reveal_device(&self, r: Uuid, n: &PairingNonce) -> Result<(), SyncError> {
        self.inner.reveal_device(r, n).await
    }
    async fn approve_device(&self, r: Uuid, h: &[Handout]) -> Result<(), SyncError> {
        self.inner.approve_device(r, h).await
    }
    async fn reject_device(&self, r: Uuid) -> Result<(), SyncError> {
        self.inner.reject_device(r).await
    }
    async fn remove_device(&self, d: Uuid) -> Result<(), SyncError> {
        self.inner.remove_device(d).await
    }
    async fn devices(&self) -> Result<Vec<DeviceRequest>, SyncError> {
        self.inner.devices().await
    }
    async fn handouts(&self, d: Uuid) -> Result<Vec<Handout>, SyncError> {
        self.inner.handouts(d).await
    }
    async fn recovery_get(&self) -> Result<Option<DevicePublic>, SyncError> {
        self.inner.recovery_get().await
    }
    async fn recovery_put(&self, p: &DevicePublic) -> Result<(), SyncError> {
        self.inner.recovery_put(p).await
    }
    async fn state(&self) -> Result<SyncState, SyncError> {
        self.inner.state().await
    }
    async fn wipe(&self) -> Result<(), SyncError> {
        self.inner.wipe().await
    }
    async fn queue_claim(&self, item: Uuid, device: Uuid) -> Result<bool, SyncError> {
        self.inner.queue_claim(item, device).await
    }
    async fn account_delete(&self) -> Result<(), SyncError> {
        if self.mode.load(Ordering::SeqCst) == SERVER_ERROR {
            return Err(SyncError::Server("account_delete: 500".into()));
        }
        self.inner.account_delete().await
    }

    async fn enroll(&self, d: Uuid, h: &str, s: &Signature) -> Result<(), SyncError> {
        self.inner.enroll(d, h, s).await
    }
    async fn trust_put_recovered(
        &self,
        v: u64,
        l: &TrustList,
        p: &Signature,
    ) -> Result<(), SyncError> {
        self.inner.trust_put_recovered(v, l, p).await
    }
    fn set_device(&self, d: Option<(Uuid, String)>) {
        self.inner.set_device(d)
    }
}

// ------------------------------------------------------------------ devices

/// One device: database, data folder, keys, engine and the events it emitted.
pub struct Dev {
    pub _dir: tempfile::TempDir,
    pub db: Arc<Db>,
    pub public: DevicePublic,
    pub sign: SignKeyPair,
    pub keys: KeyHandle,
    pub transport: Arc<Flaky>,
    pub sink: Arc<RecordingSink>,
    pub engine: Engine,
}

impl Dev {
    /// Rows waiting in the outbox.
    pub fn queued(&self) -> i64 {
        self.db
            .with(|c| c.query_row("SELECT count(*) FROM sync_outbox", [], |r| r.get(0)))
            .unwrap()
    }

    /// The events this device's engine emitted so far.
    pub fn events(&self) -> Vec<SinkEvent> {
        self.sink.events.lock().unwrap().clone()
    }

    /// A project, an account and a session, all queued.
    pub fn session(&self) -> sessions::Session {
        let p = projects::add(&self.db, &tmp_path("proj")).unwrap();
        let a = accounts::create(&self.db, ClientKind::Claude, "Work", "#fff", None).unwrap();
        sessions::create(
            &self.db,
            NewSession {
                project_id: p.id,
                account_id: a.id,
                client: ClientKind::Claude,
                title: "t".into(),
                model: None,
                worktree_path: None,
                branch: None,
                effort: None,
                permission_mode: None,
                use_worktree: false,
                parent_session_id: None,
            },
        )
        .unwrap()
    }
}

/// A unique folder path (never created) whose last part starts with `name`.
pub fn tmp_path(name: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!("{name}-{}", Uuid::now_v7()))
}

/// Fresh device key pairs and their public row.
pub fn identity() -> (DevicePublic, KemKeyPair, SignKeyPair) {
    let kem = KemKeyPair::generate();
    let sign = SignKeyPair::generate();
    let public = DevicePublic {
        id: Uuid::now_v7(),
        kem: kem.public.clone(),
        sign: sign.public.clone(),
    };
    (public, kem, sign)
}

/// Builds a device on `user` of `server` from its identity, trust and keys.
pub fn device(
    server: &Arc<FakeServer>,
    user: &str,
    (public, kem, sign): (DevicePublic, KemKeyPair, SignKeyPair),
    list: &TrustList,
    trust: VerifiedTrust,
    epochs: EpochKeys,
) -> Dev {
    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(Db::open(&dir.path().join("n.db"), &KEY).unwrap());
    db.with(|c| outbox::set_enabled(c, true)).unwrap();
    let keys: KeyHandle = Arc::new(RwLock::new(Some(DeviceKeys {
        device_id: public.id,
        kem,
        sign: SignKeyPair::from_bytes(&sign.to_bytes()).unwrap(),
        epochs,
        trust,
        pin: list.pin(),
    })));
    let transport = Arc::new(Flaky {
        inner: server.user(user),
        mode: AtomicU8::new(NORMAL),
    });
    let sink = Arc::new(RecordingSink::default());
    let engine = Engine::new(
        Arc::clone(&db),
        dir.path().to_path_buf(),
        transport.clone(),
        Arc::clone(&keys),
        sink.clone(),
    );
    Dev {
        _dir: dir,
        db,
        public,
        sign,
        keys,
        transport,
        sink,
        engine,
    }
}

/// Two devices of `user`, trusted by one list, sharing epoch 1, which the
/// server has started. Returns them and the recovery public row.
pub async fn pair(server: &Arc<FakeServer>, user: &str) -> (Dev, Dev, DevicePublic) {
    let (a, b, recovery, _, _) = pair_full(server, user).await;
    (a, b, recovery)
}

/// `pair`, also returning the trust list and the recovery signing pair (to
/// append devices paired later).
pub async fn pair_full(
    server: &Arc<FakeServer>,
    user: &str,
) -> (Dev, Dev, DevicePublic, TrustList, SignKeyPair) {
    let (ida, idb) = (identity(), identity());
    let (rkem, rsign) = RecoveryKey::generate().keys();
    let mut list = TrustList::genesis(ida.0.clone(), rkem.public.clone(), &rsign);
    list.append(idb.0.clone(), EntryState::Active, &ida.2);
    let trust = list.verify(&rsign.public).unwrap();
    let recovery = trust.recovery().clone();
    let key = SymKey::generate();
    let one = |k: &SymKey| {
        let mut e = EpochKeys::default();
        e.insert(1, SymKey(k.0));
        e
    };
    let transport = server.user(user);
    let handouts: Vec<Handout> = [&ida.0, &idb.0]
        .into_iter()
        .flat_map(|d| make_handout(&one(&key), d, &rsign))
        .collect();
    let rec = make_handout(&one(&key), &recovery, &rsign).remove(0);
    transport.rotate(1, &handouts, &rec).await.unwrap();
    let a = device(server, user, ida, &list, trust.clone(), one(&key));
    let b = device(server, user, idb, &list, trust, one(&key));
    (a, b, recovery, list, rsign)
}

/// Starts `epoch` on the server with a fresh key handed (signed by `by`) to
/// `to` and recovery only.
pub async fn rotate_to(
    server: &Arc<FakeServer>,
    user: &str,
    epoch: u32,
    by: &SignKeyPair,
    to: &[&DevicePublic],
    recovery: &DevicePublic,
) {
    let mut e = EpochKeys::default();
    e.insert(epoch, SymKey::generate());
    let handouts: Vec<Handout> = to.iter().flat_map(|d| make_handout(&e, d, by)).collect();
    let rec = make_handout(&e, recovery, by).remove(0);
    server
        .user(user)
        .rotate(epoch, &handouts, &rec)
        .await
        .unwrap();
}
