//! The sync engine end to end: two devices of one user on one `FakeServer`.
//! Changes travel A → server → B, a lost push reply resends without
//! duplicates, big queues go in batches with progress, a skewed clock warns
//! and moves stamps to server time, a wipe elsewhere stops sync, epoch
//! rotation is followed through handouts, a refused batch keeps the outbox,
//! and the server only ever stores ciphertext.

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, RwLock};

use async_trait::async_trait;
use nexum_lib::adapters::ClientKind;
use nexum_lib::events::AgentEvent;
use nexum_lib::sessions::{self, NewSession, messages};
use nexum_lib::storage::Db;
use nexum_lib::sync::SyncError;
use nexum_lib::sync::crypto::{
    DevicePublic, KemKeyPair, PairingNonce, RecoveryKey, SignKeyPair, SignPublic, SymKey,
};
use nexum_lib::sync::engine::{
    DeviceKeys, Engine, KeyHandle, RecordingSink, Signal, SinkEvent, Warning,
};
use nexum_lib::sync::fake_server::{FakeServer, FakeUser};
use nexum_lib::sync::keys::{
    EntryState, EpochKeys, Handout, TrustList, VerifiedTrust, make_handout,
};
use nexum_lib::sync::outbox::{self, RecordKind};
use nexum_lib::sync::records::RemoteRecord;
use nexum_lib::sync::transport::{DeviceRequest, PullPage, PushResult, SyncState, SyncTransport};
use nexum_lib::{accounts, projects};
use uuid::Uuid;

const KEY: [u8; 32] = [7; 32];

// ------------------------------------------------------------ test transport

/// What `Flaky::push` does next.
const NORMAL: u8 = 0;
/// Forward the push, then lose the reply (a crash or cut connection).
const LOSE_REPLY_ONCE: u8 = 1;
/// Refuse the whole batch, as an HTTP 400 does.
const INVALID: u8 = 2;

/// A `FakeUser` whose `push` can misbehave; every other call is forwarded.
struct Flaky {
    inner: FakeUser,
    mode: AtomicU8,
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
}

// ------------------------------------------------------------------ devices

/// One device: database, data folder, keys, engine and the events it emitted.
struct Dev {
    _dir: tempfile::TempDir,
    db: Arc<Db>,
    public: DevicePublic,
    sign: SignKeyPair,
    keys: KeyHandle,
    transport: Arc<Flaky>,
    sink: Arc<RecordingSink>,
    engine: Engine,
}

impl Dev {
    /// Rows waiting in the outbox.
    fn queued(&self) -> i64 {
        self.db
            .with(|c| c.query_row("SELECT count(*) FROM sync_outbox", [], |r| r.get(0)))
            .unwrap()
    }

    /// The events this device's engine emitted so far.
    fn events(&self) -> Vec<SinkEvent> {
        self.sink.events.lock().unwrap().clone()
    }

    /// A project, an account and a session, all queued.
    fn session(&self) -> sessions::Session {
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
            },
        )
        .unwrap()
    }
}

/// A unique folder path (never created) whose last part starts with `name`.
fn tmp_path(name: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!("{name}-{}", Uuid::now_v7()))
}

/// Fresh device key pairs and their public row.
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

/// Builds a device on `user` of `server` from its identity, trust and keys.
fn device(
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
async fn pair(server: &Arc<FakeServer>, user: &str) -> (Dev, Dev, DevicePublic) {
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
    (a, b, recovery)
}

/// Starts `epoch` on the server with a fresh key handed (by `by`) to `to`
/// and recovery only.
async fn rotate_to(
    server: &Arc<FakeServer>,
    user: &str,
    epoch: u32,
    by: &Dev,
    to: &[&DevicePublic],
    recovery: &DevicePublic,
) {
    let mut e = EpochKeys::default();
    e.insert(epoch, SymKey::generate());
    let handouts: Vec<Handout> = to
        .iter()
        .flat_map(|d| make_handout(&e, d, &by.sign))
        .collect();
    let rec = make_handout(&e, recovery, &by.sign).remove(0);
    server
        .user(user)
        .rotate(epoch, &handouts, &rec)
        .await
        .unwrap();
}

// -------------------------------------------------------------------- tests

#[tokio::test]
async fn change_on_a_reaches_b() {
    let server = FakeServer::new();
    let (a, b, _) = pair(&server, "u").await;
    let p = projects::add(&a.db, &tmp_path("alpha")).unwrap();
    let report = a.engine.push_once().await.unwrap();
    assert_eq!(report.pushed, 1);
    assert_eq!(a.queued(), 0);

    b.engine.pull_once().await.unwrap();
    let got = projects::list(&b.db).unwrap();
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].id, p.id);
    assert_eq!(got[0].name, p.name);
    assert_eq!(got[0].path, None, "the folder stays on device A");
    assert!(b.events().contains(&SinkEvent::Changed));
    // Applying never queues anything back.
    assert_eq!(b.queued(), 0);
    // A second pull finds nothing new.
    assert_eq!(b.engine.pull_once().await.unwrap().applied, 0);
}

#[tokio::test]
async fn crash_mid_push_resends_without_duplicates() {
    let server = FakeServer::new();
    let (a, b, _) = pair(&server, "u").await;
    let s = a.session();
    messages::append(
        &a.db,
        s.id,
        "user",
        &AgentEvent::TextDelta { text: "hi".into() },
    )
    .unwrap();

    a.transport.mode.store(LOSE_REPLY_ONCE, Ordering::SeqCst);
    assert!(matches!(
        a.engine.push_once().await,
        Err(SyncError::Network(_))
    ));
    assert_eq!(
        a.queued(),
        4,
        "nothing confirmed, so everything stays queued"
    );

    a.engine.push_once().await.unwrap();
    assert_eq!(a.queued(), 0);
    b.engine.pull_once().await.unwrap();
    assert_eq!(messages::list(&b.db, s.id).unwrap().len(), 1);
    // The resend was idempotent: the server holds one change per record.
    let page = server.user("u").pull(0, 500).await.unwrap();
    assert_eq!(page.records.len(), 4);
}

#[tokio::test]
async fn ten_thousand_messages_go_in_batches() {
    let server = FakeServer::new();
    let (a, b, _) = pair(&server, "u").await;
    let s = a.session();
    // One transaction, so the setup stays fast; the queue is what matters.
    a.db.tx(|c| {
        for seq in 1..=10_000i64 {
            let id = Uuid::now_v7();
            c.execute(
                "INSERT INTO messages (id, session_id, seq, role, kind, payload_json, created_at)
                 VALUES (?1, ?2, ?3, 'user', 'text_delta', '{\"type\":\"text_delta\",\"text\":\"m\"}', 1)",
                rusqlite::params![id.to_string(), s.id.to_string(), seq],
            )?;
            outbox::enqueue(c, id, RecordKind::Message, false)?;
        }
        Ok(())
    })
    .unwrap();
    let total = 10_003; // project, account, session and the messages

    let report = a.engine.push_once().await.unwrap();
    assert_eq!(report.pushed, total);
    assert_eq!(report.batches, 51);
    assert_eq!(server.calls("push"), 51);
    let progress: Vec<_> = a
        .events()
        .into_iter()
        .filter_map(|e| match e {
            SinkEvent::Progress { pushed, total } => Some((pushed, total)),
            _ => None,
        })
        .collect();
    assert_eq!(progress.len(), 51);
    assert_eq!(progress[0], (200, total));
    assert_eq!(*progress.last().unwrap(), (total, total));
    assert_eq!(a.queued(), 0);

    let pulled = b.engine.pull_once().await.unwrap();
    assert_eq!(pulled.pages, 21);
    assert_eq!(messages::list(&b.db, s.id).unwrap().len(), 10_000);
}

#[tokio::test]
async fn skewed_clock_warns_and_uses_server_time() {
    let server = FakeServer::new();
    let ahead = 10 * 60 * 1000;
    server.set_clock_offset(ahead);
    let (a, _b, _) = pair(&server, "u").await;
    projects::add(&a.db, &tmp_path("first")).unwrap();
    a.engine.push_once().await.unwrap();
    let warnings = a
        .events()
        .into_iter()
        .filter(|e| *e == SinkEvent::Warning(Warning::ClockSkew))
        .count();
    assert_eq!(warnings, 1);

    // Stamps written after the warning follow the server clock.
    let p = projects::add(&a.db, &tmp_path("second")).unwrap();
    let stamp: i64 =
        a.db.with(|c| {
            c.query_row(
                "SELECT updated_at FROM projects WHERE id = ?1",
                [p.id.to_string()],
                |r| r.get(0),
            )
        })
        .unwrap();
    let local = chrono::Utc::now().timestamp_millis();
    assert!(
        stamp >= local + ahead - 60_000,
        "stamp {stamp} vs local {local}"
    );
}

#[tokio::test]
async fn wipe_elsewhere_stops_with_sync_wiped() {
    let server = FakeServer::new();
    let (a, b, _) = pair(&server, "u").await;
    projects::add(&a.db, &tmp_path("x")).unwrap();
    a.engine.push_once().await.unwrap();
    b.engine.pull_once().await.unwrap();

    a.transport.wipe().await.unwrap();
    let before = projects::list(&b.db).unwrap();
    assert!(matches!(b.engine.pull_once().await, Err(SyncError::Wiped)));
    assert_eq!(projects::list(&b.db).unwrap(), before);

    // A local change is not re-uploaded silently.
    projects::add(&b.db, &tmp_path("y")).unwrap();
    assert!(matches!(b.engine.push_once().await, Err(SyncError::Wiped)));
    assert_eq!(b.queued(), 1);

    // The loop reports the error and stops.
    let (tx, rx) = tokio::sync::mpsc::channel(4);
    tx.send(Signal::Start).await.unwrap();
    let result = b.engine.run(rx).await;
    assert!(matches!(result, Err(SyncError::Wiped)));
    assert!(b.events().iter().any(|e| matches!(e, SinkEvent::Error(_))));
}

#[tokio::test]
async fn server_never_sees_plaintext() {
    let server = FakeServer::new();
    let (a, b, _) = pair(&server, "u").await;
    let name = "zebra-secret-project";
    let text = "the quick secret message text";
    let p = projects::add(&a.db, &tmp_path(name)).unwrap();
    let acc = accounts::create(&a.db, ClientKind::Claude, "Work", "#fff", None).unwrap();
    let s = sessions::create(
        &a.db,
        NewSession {
            project_id: p.id,
            account_id: acc.id,
            client: ClientKind::Claude,
            title: "t".into(),
            model: None,
            worktree_path: None,
            branch: None,
            effort: None,
            permission_mode: None,
            use_worktree: false,
        },
    )
    .unwrap();
    messages::append(
        &a.db,
        s.id,
        "user",
        &AgentEvent::TextDelta { text: text.into() },
    )
    .unwrap();
    a.engine.push_once().await.unwrap();
    b.engine.pull_once().await.unwrap();
    assert!(projects::list(&b.db).unwrap()[0].name.starts_with(name));

    let stored = server.stored_bytes();
    assert!(!stored.is_empty());
    for needle in [name.as_bytes(), text.as_bytes(), b"secret"] {
        assert!(
            !stored.windows(needle.len()).any(|w| w == needle),
            "server stored {:?}",
            String::from_utf8_lossy(needle)
        );
    }
}

#[tokio::test]
async fn epoch_refused_push_fetches_handout_and_retries() {
    let server = FakeServer::new();
    let (a, b, recovery) = pair(&server, "u").await;
    // B rotates to epoch 2 and hands its key to both devices; A hasn't seen it.
    rotate_to(&server, "u", 2, &b, &[&a.public, &b.public], &recovery).await;
    projects::add(&a.db, &tmp_path("after-rotation")).unwrap();

    let report = a.engine.push_once().await.unwrap();
    assert_eq!(report.pushed, 1);
    assert_eq!(a.queued(), 0);
    assert!(server.calls("handouts") >= 1);
    let has_epoch_2 = a
        .keys
        .read()
        .unwrap()
        .as_ref()
        .unwrap()
        .epochs
        .get(2)
        .is_ok();
    assert!(has_epoch_2);
    let page = server.user("u").pull(0, 500).await.unwrap();
    assert_eq!(page.records[0].epoch, 2, "re-sealed under the new epoch");
}

#[tokio::test]
async fn removed_device_stops_with_removed() {
    let server = FakeServer::new();
    let (a, b, recovery) = pair(&server, "u").await;
    rotate_to(&server, "u", 2, &b, &[&b.public], &recovery).await;
    projects::add(&a.db, &tmp_path("locked-out")).unwrap();
    assert!(matches!(
        a.engine.push_once().await,
        Err(SyncError::Removed)
    ));
    assert_eq!(a.queued(), 1);
}

#[tokio::test]
async fn batch_invalid_keeps_outbox() {
    let server = FakeServer::new();
    let (a, _b, _) = pair(&server, "u").await;
    a.session();
    a.transport.mode.store(INVALID, Ordering::SeqCst);
    assert!(matches!(
        a.engine.push_once().await,
        Err(SyncError::Invalid(_))
    ));
    assert_eq!(a.queued(), 3);
}

#[tokio::test]
async fn engine_without_keys_does_nothing() {
    let server = FakeServer::new();
    let (a, _b, _) = pair(&server, "u").await;
    *a.keys.write().unwrap() = None;
    projects::add(&a.db, &tmp_path("idle")).unwrap();
    assert_eq!(a.engine.push_once().await.unwrap().pushed, 0);
    assert_eq!(a.engine.pull_once().await.unwrap().applied, 0);
    assert_eq!(server.calls("push") + server.calls("pull"), 0);
}
