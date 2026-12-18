//! Device flows (`sync::devices`) on one `FakeServer`: first setup, pairing
//! with the verification code, recovery, removal with key rotation, and how
//! the engine behaves for devices that were offline across a rotation.

mod sync_support;

use std::path::PathBuf;
use std::sync::atomic::AtomicU8;
use std::sync::{Arc, RwLock};

use async_trait::async_trait;
use nexum_lib::projects;
use nexum_lib::storage::Db;
use nexum_lib::sync::auth::AppAuth;
use nexum_lib::sync::commands::{
    SyncParts, bind_signed_in, delete_account, forget_account_locally,
};
use nexum_lib::sync::crypto::{
    DevicePublic, KemKeyPair, PairingNonce, SignKeyPair, SignPublic, Signature, commitment,
};
use nexum_lib::sync::devices::{Devices, JoinStep, bind_account};
use nexum_lib::sync::engine::{Engine, KeyHandle, RecordingSink};
use nexum_lib::sync::fake_server::{FakeServer, FakeUser};
use nexum_lib::sync::keys::{Handout, TrustList};
use nexum_lib::sync::records::RemoteRecord;
use nexum_lib::sync::transport::{
    DeviceRequest, PullPage, PushResult, SyncConfig, SyncState, SyncTransport,
};
use nexum_lib::sync::{SyncError, secret_put};
use sync_support::{Flaky, KEY, NORMAL, SERVER_ERROR, tmp_path};
use uuid::Uuid;

/// One device: its database, device flows and engine on a shared server.
struct Node {
    _dir: tempfile::TempDir,
    db: Arc<Db>,
    devices: Devices,
    engine: Engine,
}

/// A device of `user` talking to `server` through `transport`.
fn node_with(transport: Arc<dyn SyncTransport>) -> Node {
    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(Db::open(&dir.path().join("n.db"), &KEY).unwrap());
    let keys: KeyHandle = Arc::new(RwLock::new(None));
    let devices = Devices::new(db.clone(), transport.clone(), keys.clone());
    let engine = Engine::new(
        db.clone(),
        dir.path().to_path_buf(),
        transport,
        keys,
        Arc::new(RecordingSink::default()),
    );
    Node {
        _dir: dir,
        db,
        devices,
        engine,
    }
}

fn node(server: &Arc<FakeServer>) -> Node {
    node_with(Arc::new(server.user("u")))
}

/// The first device, set up and confirmed. Returns it and the recovery key text.
async fn first(server: &Arc<FakeServer>) -> (Node, String) {
    set_up(node(server)).await
}

/// The first device, signed in to account `sub` (bound) before its setup.
async fn first_bound(server: &Arc<FakeServer>, sub: &str) -> Node {
    let a = node(server);
    assert!(
        !bind_account(&a.db, sub).unwrap(),
        "no keys yet: just binds"
    );
    set_up(a).await.0
}

/// Sets up `a` as the first device and confirms the recovery key.
async fn set_up(a: Node) -> (Node, String) {
    let text = a.devices.setup().await.unwrap();
    let last = text.rsplit('-').next().unwrap().to_lowercase();
    a.devices.setup_confirm(&last).unwrap();
    (a, text)
}

/// Pairs `new` through `by` (the user compares equal codes and approves).
async fn pair(by: &Node, new: &Node) {
    new.devices.join_request().await.unwrap();
    assert_eq!(
        new.devices.join_poll().await.unwrap().step,
        JoinStep::Waiting
    );
    let p = by.devices.pending().await.unwrap();
    assert_eq!(p.len(), 1);
    let code_new = new.devices.join_poll().await.unwrap().code.unwrap();
    let p = by.devices.pending().await.unwrap();
    assert_eq!(p[0].code.as_deref(), Some(code_new.as_str()));
    by.devices.approve(p[0].id).await.unwrap();
    assert_eq!(
        new.devices.join_poll().await.unwrap().step,
        JoinStep::Approved
    );
    new.devices.join_finish().await.unwrap();
}

fn project_names(db: &Db) -> Vec<String> {
    projects::list(db)
        .unwrap()
        .into_iter()
        .map(|p| p.name)
        .collect()
}

/// Adds a project named after `name` and returns its name.
fn add_project(db: &Db, name: &str) -> String {
    let path: PathBuf = tmp_path(name);
    projects::add(db, &path).unwrap().name
}

#[tokio::test]
async fn pairing_end_to_end() {
    let server = FakeServer::strict();
    let (a, _) = first(&server).await;
    let b = node(&server);
    pair(&a, &b).await;

    let name = add_project(&a.db, "shared");
    a.engine.push_once().await.unwrap();
    b.engine.pull_once().await.unwrap();
    assert!(project_names(&b.db).contains(&name));

    // Both list two trusted devices; each knows which one it is.
    let list = b.devices.list().await.unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list.iter().filter(|d| d.this_device).count(), 1);

    // Keys survive a restart: a new `Devices` on B's database loads them.
    let keys: KeyHandle = Arc::new(RwLock::new(None));
    let again = Devices::new(b.db.clone(), Arc::new(server.user("u")), keys.clone());
    assert!(again.load().unwrap());
    assert!(keys.read().unwrap().is_some());
}

#[tokio::test]
async fn setup_refuses_an_account_that_has_data_and_checks_the_last_group() {
    let server = FakeServer::strict();
    let (_a, _) = first(&server).await;
    let b = node(&server);
    assert!(matches!(
        b.devices.setup().await,
        Err(SyncError::Conflict(_))
    ));

    let c = node(&FakeServer::strict());
    c.devices.setup().await.unwrap();
    assert!(matches!(
        c.devices.setup_confirm("ZZZZ"),
        Err(SyncError::WrongRecoveryKey)
    ));
}

/// A server that swaps the joining device's keys (and commitment and
/// revealed nonce, consistently) for its own when the approver reads them.
struct Mitm {
    inner: FakeUser,
    fake: DevicePublic,
    nonce: PairingNonce,
}

impl Mitm {
    fn new(inner: FakeUser) -> Self {
        let kem = KemKeyPair::generate();
        let sign = SignKeyPair::generate();
        Self {
            inner,
            fake: DevicePublic {
                id: Uuid::now_v7(),
                kem: kem.public,
                sign: sign.public,
            },
            nonce: PairingNonce::generate(),
        }
    }
}

#[async_trait]
impl SyncTransport for Mitm {
    async fn devices(&self) -> Result<Vec<DeviceRequest>, SyncError> {
        let mut v = self.inner.devices().await?;
        for r in &mut v {
            r.device = DevicePublic {
                id: r.device.id,
                ..self.fake.clone()
            };
            r.commitment = commitment(&r.device, &self.nonce);
            if r.revealed_nonce.is_some() {
                r.revealed_nonce = Some(self.nonce.clone());
            }
        }
        Ok(v)
    }
    async fn push(&self, g: i64, r: &[RemoteRecord]) -> Result<PushResult, SyncError> {
        self.inner.push(g, r).await
    }
    async fn pull(&self, after: i64, limit: u32) -> Result<PullPage, SyncError> {
        self.inner.pull(after, limit).await
    }
    async fn rotate(&self, e: u32, h: &[Handout], r: &Handout) -> Result<(), SyncError> {
        self.inner.rotate(e, h, r).await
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

#[tokio::test]
async fn server_swapped_key_shows_different_codes() {
    let server = FakeServer::strict();
    let a = node_with(Arc::new(Mitm::new(server.user("u"))));
    a.devices.setup().await.unwrap();
    let b = node(&server);
    b.devices.join_request().await.unwrap();
    a.devices.pending().await.unwrap();
    let code_b = b.devices.join_poll().await.unwrap().code.unwrap();
    let code_a = a.devices.pending().await.unwrap()[0].code.clone().unwrap();
    assert_ne!(code_a, code_b, "a swapped key must show a different code");
}

#[tokio::test]
async fn approve_twice_is_noop() {
    let server = FakeServer::strict();
    let (a, _) = first(&server).await;
    let b = node(&server);
    pair(&a, &b).await;
    let id = a.devices.pending().await.unwrap();
    assert!(id.is_empty(), "approved requests are no longer pending");
    let req = server.user("u").devices().await.unwrap()[0].id;
    let before = server.user("u").trust_get().await.unwrap().unwrap().version;
    a.devices.approve(req).await.unwrap();
    let after = server.user("u").trust_get().await.unwrap().unwrap().version;
    assert_eq!(before, after, "no second trust entry");
}

#[tokio::test]
async fn two_pending_devices_get_distinct_codes() {
    let server = FakeServer::strict();
    let (a, _) = first(&server).await;
    let (b, c) = (node(&server), node(&server));
    b.devices.join_request().await.unwrap();
    c.devices.join_request().await.unwrap();
    a.devices.pending().await.unwrap();
    let code_b = b.devices.join_poll().await.unwrap().code.unwrap();
    let code_c = c.devices.join_poll().await.unwrap().code.unwrap();
    assert_ne!(code_b, code_c);
    let mut seen: Vec<String> = a
        .devices
        .pending()
        .await
        .unwrap()
        .into_iter()
        .filter_map(|p| p.code)
        .collect();
    seen.sort();
    let mut want = vec![code_b, code_c];
    want.sort();
    assert_eq!(seen, want);
}

#[tokio::test]
async fn recover_with_no_device_left() {
    let server = FakeServer::strict();
    let (a, text) = first(&server).await;
    let name = add_project(&a.db, "kept");
    a.engine.push_once().await.unwrap();
    drop(a); // every device is lost

    let fresh = node(&server);
    fresh.devices.recover(&text).await.unwrap();
    fresh.engine.pull_once().await.unwrap();
    assert!(project_names(&fresh.db).contains(&name));
}

#[tokio::test]
async fn wrong_recovery_key_is_refused() {
    let server = FakeServer::strict();
    let (_a, _) = first(&server).await;
    let (_other, other_text) = first(&FakeServer::strict()).await;
    let fresh = node(&server);
    assert!(matches!(
        fresh.devices.recover(&other_text).await,
        Err(SyncError::WrongRecoveryKey)
    ));
    assert!(matches!(
        fresh.devices.recover("not a key").await,
        Err(SyncError::WrongRecoveryKey)
    ));
}

#[tokio::test]
async fn tampered_recovery_public_key_is_detected() {
    // The server itself is the attacker here, so it skips its own device check.
    let server = FakeServer::new();
    let (_a, text) = first(&server).await;
    // The server swaps the stored recovery publics for its own.
    let kem = KemKeyPair::generate();
    let sign = SignKeyPair::generate();
    server
        .user("u")
        .recovery_put(&DevicePublic {
            id: Uuid::nil(),
            kem: kem.public,
            sign: sign.public,
        })
        .await
        .unwrap();
    let fresh = node(&server);
    assert!(matches!(
        fresh.devices.recover(&text).await,
        Err(SyncError::Untrusted)
    ));
}

#[tokio::test]
async fn removed_device_cannot_read_new_or_write() {
    let server = FakeServer::strict();
    let (a, _) = first(&server).await;
    let b = node(&server);
    pair(&a, &b).await;
    let b_id = b
        .devices
        .list()
        .await
        .unwrap()
        .into_iter()
        .find(|d| d.this_device)
        .unwrap()
        .id;

    a.devices.remove(b_id).await.unwrap();
    assert_eq!(a.devices.list().await.unwrap().len(), 1);

    let secret = add_project(&a.db, "after-removal");
    a.engine.push_once().await.unwrap();
    let _ = b.engine.pull_once().await;
    assert!(
        !project_names(&b.db).contains(&secret),
        "B can't read new data"
    );

    add_project(&b.db, "from-removed");
    assert!(matches!(
        b.engine.push_once().await,
        Err(SyncError::Removed)
    ));
}

#[tokio::test]
async fn offline_trusted_device_reencrypts_after_rotation() {
    let server = FakeServer::strict();
    let (a, _) = first(&server).await;
    let (b, c) = (node(&server), node(&server));
    pair(&a, &b).await;
    pair(&a, &c).await;
    let c_id = c
        .devices
        .list()
        .await
        .unwrap()
        .into_iter()
        .find(|d| d.this_device)
        .unwrap()
        .id;

    // B queues a change while offline, then A removes C (new epoch).
    let name = add_project(&b.db, "offline-edit");
    a.devices.remove(c_id).await.unwrap();

    b.engine.push_once().await.unwrap();
    a.engine.pull_once().await.unwrap();
    assert!(project_names(&a.db).contains(&name));
}

#[tokio::test]
async fn removed_offline_device_shows_removed() {
    let server = FakeServer::strict();
    let (a, _) = first(&server).await;
    let b = node(&server);
    pair(&a, &b).await;
    let b_id = b
        .devices
        .list()
        .await
        .unwrap()
        .into_iter()
        .find(|d| d.this_device)
        .unwrap()
        .id;

    add_project(&b.db, "queued-offline");
    a.devices.remove(b_id).await.unwrap();
    let err = b.engine.push_once().await.unwrap_err();
    assert!(matches!(err, SyncError::Removed));
    assert_eq!(err.code(), "sync.removed");
}

#[tokio::test]
async fn wipe_then_start_again() {
    let server = FakeServer::strict();
    let (a, _) = first(&server).await;
    add_project(&a.db, "old");
    a.engine.push_once().await.unwrap();
    a.devices.wipe().await.unwrap();
    assert!(server.user("u").trust_get().await.unwrap().is_none());
    let text = a.devices.setup().await.unwrap();
    assert!(!text.is_empty());
    let last = text.rsplit('-').next().unwrap();
    a.devices.setup_confirm(last).unwrap();
    add_project(&a.db, "new");
    a.engine.push_once().await.unwrap();
}

#[tokio::test]
async fn data_from_before_setup_uploads() {
    let server = FakeServer::strict();
    let a = node(&server);
    let name = add_project(&a.db, "before-setup");
    let text = a.devices.setup().await.unwrap();
    a.devices
        .setup_confirm(text.rsplit('-').next().unwrap())
        .unwrap();
    a.engine.push_once().await.unwrap();
    let b = node(&server);
    pair(&a, &b).await;
    b.engine.pull_once().await.unwrap();
    assert!(project_names(&b.db).contains(&name));
}

/// A Nexum sign-in for account `sub`, stored straight in `db` (fresh access
/// token, no refresh token, so nothing calls the network).
fn store_sign_in(db: &Db, sub: &str) {
    let t = serde_json::json!({"access": "a", "refresh": null, "expires_at": i64::MAX / 2,
                               "email": "user@example.com", "sub": sub});
    secret_put(db, "session_tokens", t.to_string().as_bytes()).unwrap();
}

/// The app's sync parts on `n`'s database, talking through `transport`.
fn parts_for(n: &Node, transport: Arc<dyn SyncTransport>) -> SyncParts {
    let cfg = SyncConfig {
        sync_url: "http://127.0.0.1:9".into(),
        client_id: "nexum-desktop".into(),
    };
    let auth = Arc::new(AppAuth::new(cfg, n.db.clone()).unwrap());
    SyncParts::build(n.db.clone(), n._dir.path().to_path_buf(), auth, transport)
}

/// Whether the database still holds sync keys.
fn has_keys(db: &Arc<Db>, server: &Arc<FakeServer>) -> bool {
    Devices::new(db.clone(), Arc::new(server.user("u")), KeyHandle::default())
        .load()
        .unwrap()
}

/// The `sync_state` value of `account`, if any.
fn bound_account(db: &Db) -> Option<String> {
    use rusqlite::OptionalExtension;
    db.with(|c| {
        c.query_row(
            "SELECT value FROM sync_state WHERE key = 'account'",
            [],
            |r| r.get(0),
        )
        .optional()
    })
    .unwrap()
}

#[tokio::test]
async fn new_account_drops_old_keys() {
    let server = FakeServer::strict();
    let a = first_bound(&server, "a").await;
    assert!(!bind_account(&a.db, "a").unwrap());
    add_project(&a.db, "queued");

    assert!(bind_account(&a.db, "b").unwrap(), "another account");
    a.devices.forget().unwrap();
    assert!(!has_keys(&a.db, &server));
    let queued: i64 =
        a.db.with(|c| c.query_row("SELECT count(*) FROM sync_outbox", [], |r| r.get(0)))
            .unwrap();
    assert_eq!(queued, 0);
    assert!(!bind_account(&a.db, "b").unwrap());
    assert_eq!(bound_account(&a.db).as_deref(), Some("b"));
}

#[tokio::test]
async fn account_deleted_forgets_locally() {
    let server = FakeServer::strict();
    let a = first_bound(&server, "u").await;
    store_sign_in(&a.db, "u");
    let name = add_project(&a.db, "kept");
    let parts = parts_for(&a, Arc::new(server.user("u")));

    // Deleted from another computer.
    server.user("u").account_delete().await.unwrap();
    let err = a.engine.push_once().await.unwrap_err();
    assert!(matches!(err, SyncError::AccountDeleted), "{err:?}");
    assert_eq!(err.code(), "sync.account_deleted");

    forget_account_locally(&parts).await.unwrap();
    assert!(!parts.auth.status().await.unwrap().signed_in);
    assert!(!has_keys(&a.db, &server));
    assert_eq!(bound_account(&a.db), None);
    assert!(project_names(&a.db).contains(&name));
}

#[tokio::test]
async fn delete_account_failure_changes_nothing() {
    let server = FakeServer::strict();
    let a = first_bound(&server, "u").await;
    store_sign_in(&a.db, "u");
    let flaky = Arc::new(Flaky {
        inner: server.user("u"),
        mode: AtomicU8::new(SERVER_ERROR),
    });
    let parts = parts_for(&a, flaky.clone());

    assert!(matches!(
        delete_account(&parts).await,
        Err(SyncError::Server(_))
    ));
    assert!(parts.auth.status().await.unwrap().signed_in);
    assert!(has_keys(&a.db, &server));
    assert_eq!(bound_account(&a.db).as_deref(), Some("u"));

    // Retried once the server is back: gone there, forgotten here.
    flaky
        .mode
        .store(NORMAL, std::sync::atomic::Ordering::SeqCst);
    delete_account(&parts).await.unwrap();
    assert!(!parts.auth.status().await.unwrap().signed_in);
    assert!(!has_keys(&a.db, &server));
    assert!(matches!(
        server.user("u").trust_get().await,
        Err(SyncError::AccountDeleted)
    ));
}

#[tokio::test]
async fn no_keys_no_binding_just_binds() {
    let a = node(&FakeServer::strict());
    assert!(!bind_account(&a.db, "a").unwrap());
    assert_eq!(bound_account(&a.db).as_deref(), Some("a"));
    // Without keys there is nothing to protect: another account just rebinds.
    assert!(!bind_account(&a.db, "b").unwrap());
    assert_eq!(bound_account(&a.db).as_deref(), Some("b"));
}

/// Keys from before account binding existed belong to an unknown account:
/// sign-in must drop them, even for the same account.
#[tokio::test]
async fn unbound_keys_are_dropped_on_sign_in() {
    let server = FakeServer::strict();
    let (a, _) = first(&server).await;
    add_project(&a.db, "queued");
    assert!(
        bind_account(&a.db, "u").unwrap(),
        "unbound keys: must forget"
    );
    assert_eq!(
        bound_account(&a.db),
        None,
        "nothing stored until the keys are gone"
    );
    let parts = parts_for(&a, Arc::new(server.user("u")));
    bind_signed_in(&parts, Some("u")).unwrap();
    assert!(!has_keys(&a.db, &server));
    assert_eq!(bound_account(&a.db).as_deref(), Some("u"));
    // Old stores without an account id skip the check entirely.
    bind_signed_in(&parts, None).unwrap();
    assert_eq!(bound_account(&a.db).as_deref(), Some("u"));
}

#[tokio::test]
async fn removed_device_cannot_wipe_the_account() {
    let server = FakeServer::strict();
    let (a, _) = first(&server).await;
    let b = node(&server);
    pair(&a, &b).await;
    let b_id = b
        .devices
        .list()
        .await
        .unwrap()
        .into_iter()
        .find(|d| d.this_device)
        .unwrap()
        .id;
    a.devices.remove(b_id).await.unwrap();
    assert!(matches!(b.devices.wipe().await, Err(SyncError::Removed)));
    assert!(!server.enrolled("u").contains(&b_id));
}

#[tokio::test]
async fn device_set_up_before_the_update_enrolls_on_start() {
    let server = FakeServer::strict();
    let (a, _) = first(&server).await;
    // As if set up by an older version: keys stored, no device secret.
    a.db.tx(|c| {
        c.execute("DELETE FROM sync_secrets WHERE name = 'device_secret'", [])?;
        Ok(())
    })
    .unwrap();
    let transport = Arc::new(server.user("u"));
    let keys: KeyHandle = Arc::new(RwLock::new(None));
    let again = Devices::new(a.db.clone(), transport.clone(), keys);
    assert!(again.load().unwrap());
    // Without a secret its writes are refused...
    assert!(matches!(
        transport.push(0, &[]).await,
        Err(SyncError::Removed)
    ));
    again.ensure_enrolled().await.unwrap();
    // ...and after enrolling they go through.
    transport.push(0, &[]).await.unwrap();
}
