//! The sync engine end to end: two devices of one user on one `FakeServer`.
//! Changes travel A → server → B, a lost push reply resends without
//! duplicates, big queues go in batches with progress, an edit after pulling
//! a future-stamped copy still wins, a wipe elsewhere stops sync, epoch
//! rotation is followed through handouts, a refused batch keeps the outbox,
//! and the server only ever stores ciphertext. Clock skew is in
//! `sync_clock.rs`: its offset is process-wide, so it needs its own binary.

mod sync_support;

use std::sync::atomic::Ordering;

use nexum_lib::adapters::ClientKind;
use nexum_lib::events::AgentEvent;
use nexum_lib::sessions::{self, NewSession, messages};
use nexum_lib::sync::SyncError;
use nexum_lib::sync::crypto::{SymKey, seal};
use nexum_lib::sync::engine::{Signal, SinkEvent};
use nexum_lib::sync::fake_server::FakeServer;
use nexum_lib::sync::keys::EntryState;
use nexum_lib::sync::outbox::{self, RecordKind};
use nexum_lib::sync::records::{RemoteRecord, record_aad};
use nexum_lib::sync::transport::SyncTransport;
use nexum_lib::{accounts, projects};
use sync_support::*;
use uuid::Uuid;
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
    let (tx, mut rx) = tokio::sync::mpsc::channel(4);
    tx.send(Signal::Start).await.unwrap();
    let result = b.engine.run(&mut rx).await;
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
            parent_session_id: None,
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
    rotate_to(&server, "u", 2, &b.sign, &[&a.public, &b.public], &recovery).await;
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
    rotate_to(&server, "u", 2, &b.sign, &[&b.public], &recovery).await;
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

/// Makes account `id` on `dev` look written by a clock 3 hours ahead, and
/// queues it, as that device would have.
fn stamp_three_hours_ahead(dev: &Dev, id: Uuid) -> i64 {
    let t = chrono::Utc::now().timestamp_millis() + 3 * 60 * 60 * 1000;
    dev.db
        .with(|c| {
            c.execute(
                "UPDATE accounts SET updated_at = ?2 WHERE id = ?1",
                rusqlite::params![id.to_string(), t],
            )
        })
        .unwrap();
    t
}

#[tokio::test]
async fn edit_after_pulling_future_stamped_copy_wins() {
    let server = FakeServer::new();
    let (a, b, _) = pair(&server, "u").await;
    let acc = accounts::create(&b.db, ClientKind::Claude, "Work", "#fff", None).unwrap();
    let t_b = stamp_three_hours_ahead(&b, acc.id);
    b.engine.push_once().await.unwrap();
    a.engine.pull_once().await.unwrap();

    accounts::update(&a.db, acc.id, "Renamed on A", "#000", None).unwrap();
    let stamp: i64 =
        a.db.with(|c| {
            c.query_row(
                "SELECT updated_at FROM accounts WHERE id = ?1",
                [acc.id.to_string()],
                |r| r.get(0),
            )
        })
        .unwrap();
    assert!(
        stamp > t_b,
        "the edit is stamped after the copy it replaces"
    );
    assert_eq!(a.engine.push_once().await.unwrap().pushed, 1);
    b.engine.pull_once().await.unwrap();
    assert_eq!(
        accounts::get(&b.db, acc.id).unwrap().unwrap().name,
        "Renamed on A"
    );
}

#[tokio::test]
async fn delete_after_pulling_future_stamped_copy_wins() {
    let server = FakeServer::new();
    let (a, b, _) = pair(&server, "u").await;
    let acc = accounts::create(&b.db, ClientKind::Claude, "Work", "#fff", None).unwrap();
    stamp_three_hours_ahead(&b, acc.id);
    b.engine.push_once().await.unwrap();
    a.engine.pull_once().await.unwrap();

    accounts::remove(&a.db, acc.id).unwrap();
    assert_eq!(a.engine.push_once().await.unwrap().pushed, 1);
    b.engine.pull_once().await.unwrap();
    assert!(accounts::get(&b.db, acc.id).unwrap().is_none());
}

#[tokio::test]
async fn handout_from_device_paired_later_is_accepted() {
    let server = FakeServer::new();
    let (a, b, recovery, mut list, _) = pair_full(&server, "u").await;
    // C joins after A loaded its trust list, then rotates and hands out keys.
    let (c_pub, _c_kem, c_sign) = identity();
    list.append(c_pub.clone(), EntryState::Active, &a.sign);
    server.user("u").trust_put(0, &list).await.unwrap();
    rotate_to(
        &server,
        "u",
        2,
        &c_sign,
        &[&a.public, &b.public, &c_pub],
        &recovery,
    )
    .await;
    projects::add(&a.db, &tmp_path("after-c")).unwrap();

    assert_eq!(a.engine.push_once().await.unwrap().pushed, 1);
    assert!(server.calls("trust_get") >= 1);
    let pinned = a.keys.read().unwrap().as_ref().unwrap().pin.version;
    assert_eq!(pinned, list.version);
}

#[tokio::test]
async fn poison_outbox_row_does_not_block_others_or_pull() {
    let server = FakeServer::new();
    let (a, b, _) = pair(&server, "u").await;
    // A row no encoder can handle, queued before a good one.
    let poison = Uuid::now_v7();
    a.db.with(|c| {
        c.execute(
            "INSERT INTO sync_outbox (record_id, kind, deleted, queued_at) VALUES (?1, 'trust_list', 0, 1)",
            [poison.to_string()],
        )
    })
    .unwrap();
    projects::add(&a.db, &tmp_path("good")).unwrap();
    assert_eq!(a.engine.push_once().await.unwrap().pushed, 1);
    assert_eq!(a.queued(), 1, "the poison row stays queued");
    assert!(a.events().iter().any(|e| matches!(e, SinkEvent::Error(_))));

    // Even when every push fails, the loop still pulls.
    let from_b = projects::add(&b.db, &tmp_path("from-b")).unwrap();
    b.engine.push_once().await.unwrap();
    a.transport.mode.store(INVALID, Ordering::SeqCst);
    let (tx, mut rx) = tokio::sync::mpsc::channel(4);
    tx.send(Signal::Start).await.unwrap();
    drop(tx);
    a.engine.run(&mut rx).await.unwrap();
    assert!(projects::get(&a.db, from_b.id).unwrap().is_some());
}

#[tokio::test]
async fn unreadable_body_is_parked_as_unknown() {
    let server = FakeServer::new();
    let (_a, b, _) = pair(&server, "u").await;
    let key = SymKey(
        b.keys
            .read()
            .unwrap()
            .as_ref()
            .unwrap()
            .epochs
            .get(1)
            .unwrap()
            .0,
    );
    let id = Uuid::now_v7();
    let record = RemoteRecord {
        id,
        epoch: 1,
        updated_at: 5,
        deleted: false,
        sealed: seal(&key, &record_aad(id, 1), b"{not json from a newer Nexum"),
    };
    server.user("u").push(0, &[record]).await.unwrap();

    b.engine.pull_once().await.unwrap();
    let parked: i64 =
        b.db.with(|c| {
            c.query_row(
                "SELECT count(*) FROM sync_state WHERE key = ?1",
                [format!("unknown:{id}")],
                |r| r.get(0),
            )
        })
        .unwrap();
    assert_eq!(parked, 1);
}
