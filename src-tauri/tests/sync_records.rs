//! Record bodies and remote apply: `encode` carries only synced fields,
//! `apply` is last-writer-wins, skips duplicate messages, parks orphans and
//! unknown kinds instead of failing, hides an in-use account a remote device
//! deleted, and never queues anything back to the server.

use nexum_lib::adapters::ClientKind;
use nexum_lib::events::AgentEvent;
use nexum_lib::layouts::{self, Layout};
use nexum_lib::sessions::{self, NewSession, SessionStatus, messages};
use nexum_lib::storage::Db;
use nexum_lib::sync::SyncError;
use nexum_lib::sync::outbox::{self, RecordKind};
use nexum_lib::sync::records::{self, Applied, Body, RemoteRecord};
use nexum_lib::{accounts, projects, queue};
use std::path::Path;
use uuid::Uuid;

const KEY: [u8; 32] = [7; 32];

/// One device: its database and its data folder (where account folders go).
struct Device {
    dir: tempfile::TempDir,
    db: Db,
    id: Uuid,
}

impl Device {
    /// A fresh device with sync on, so any stray enqueue would show.
    fn new() -> Device {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(&dir.path().join("n.db"), &KEY).unwrap();
        db.with(|c| outbox::set_enabled(c, true)).unwrap();
        Device {
            dir,
            db,
            id: Uuid::now_v7(),
        }
    }

    /// Applies one remote record in its own transaction.
    fn try_apply(&self, remote: RemoteRecord, body: Body) -> Result<Applied, SyncError> {
        self.db
            .tx(|c| Ok(records::apply(c, self.dir.path(), remote, body)))
            .unwrap()
    }

    /// Applies one remote record that must be accepted.
    fn apply(&self, remote: RemoteRecord, body: Body) -> Applied {
        self.try_apply(remote, body).unwrap()
    }

    /// Applies a deletion marker for `id`.
    fn delete(&self, id: Uuid) -> Applied {
        let body = records::encode_deleted(RecordKind::Account, 99);
        self.apply(
            RemoteRecord {
                deleted: true,
                ..remote(id, 99)
            },
            body,
        )
    }

    /// Encodes one local record.
    fn encode(&self, id: Uuid, kind: RecordKind) -> Body {
        self.db
            .with(|c| Ok(records::encode(c, id, kind, self.id)))
            .unwrap()
            .unwrap()
    }

    /// Encodes a record here and applies it on `to`, with a matching header.
    fn ship(&self, to: &Device, id: Uuid, kind: RecordKind) -> Applied {
        let body = self.encode(id, kind);
        to.apply(remote(id, body.updated_at), body)
    }

    /// The value of a `sync_state` key, if set.
    fn state(&self, key: &str) -> Option<String> {
        self.db
            .with(|c| {
                use rusqlite::OptionalExtension;
                c.query_row("SELECT value FROM sync_state WHERE key = ?1", [key], |r| {
                    r.get(0)
                })
                .optional()
            })
            .unwrap()
    }

    /// How many entries wait in the outbox.
    fn queued(&self) -> i64 {
        self.db
            .with(|c| c.query_row("SELECT count(*) FROM sync_outbox", [], |r| r.get(0)))
            .unwrap()
    }

    /// A project, an account (with its own folder) and a session.
    fn session(&self) -> sessions::Session {
        let p = projects::add(&self.db, &self.dir.path().join("proj")).unwrap();
        let a = accounts::create(
            &self.db,
            ClientKind::Claude,
            "Work",
            "#fff",
            Some(self.dir.path().join("secret-config")),
        )
        .unwrap();
        sessions::create(
            &self.db,
            NewSession {
                project_id: p.id,
                account_id: a.id,
                client: ClientKind::Claude,
                title: "t".into(),
                model: None,
                worktree_path: Some(self.dir.path().join("secret-worktree")),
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

/// A live (not deleted) remote record header.
fn remote(id: Uuid, updated_at: i64) -> RemoteRecord {
    RemoteRecord {
        id,
        epoch: 1,
        updated_at,
        deleted: false,
        sealed: Vec::new(),
    }
}

/// The id of a session's first message.
fn first_message_id(d: &Device, session: Uuid) -> Uuid {
    d.db.with(|c| {
        c.query_row(
            "SELECT id FROM messages WHERE session_id = ?1 AND seq = 1",
            [session.to_string()],
            |r| r.get::<_, String>(0),
        )
    })
    .map(|s| Uuid::parse_str(&s).unwrap())
    .unwrap()
}

#[test]
fn encode_never_contains_local_only_fields() {
    let a = Device::new();
    let s = a.session();
    sessions::set_cli_session_id(&a.db, s.id, Some("cli-secret-id")).unwrap();
    sessions::set_status(&a.db, s.id, SessionStatus::Running).unwrap();
    for (id, kind) in [
        (s.id, RecordKind::Session),
        (s.account_id, RecordKind::Account),
        (s.project_id, RecordKind::Project),
    ] {
        let text = serde_json::to_string(&a.encode(id, kind)).unwrap();
        for banned in [
            "config_dir",
            "worktree_path",
            "cli_session_id",
            "status",
            "hidden",
            "secret-config",
            "secret-worktree",
            "cli-secret-id",
            a.dir.path().to_str().unwrap(),
        ] {
            assert!(
                !text.contains(banned),
                "{kind:?} body leaks {banned}: {text}"
            );
        }
    }
    let body = a.encode(s.id, RecordKind::Session);
    assert_eq!(body.v, 1);
    assert_eq!(body.kind, RecordKind::Session);
    // Made here (origin_device NULL), so it carries this device's id.
    assert_eq!(body.fields["origin_device"], a.id.to_string());
    let acc = a.encode(s.account_id, RecordKind::Account);
    assert_eq!(acc.fields["default_login"], false);
}

#[test]
fn older_remote_does_not_overwrite() {
    let b = Device::new();
    let p = projects::add(&b.db, Path::new("/code/nexum")).unwrap();
    let local =
        b.db.with(|c| {
            c.query_row(
                "SELECT updated_at FROM projects WHERE id = ?1",
                [p.id.to_string()],
                |r| r.get::<_, i64>(0),
            )
        })
        .unwrap();
    let body = |name: &str, t: i64| Body {
        v: 1,
        kind: RecordKind::Project,
        deleted: false,
        updated_at: t,
        fields: serde_json::json!({ "name": name, "created_at": 1 }),
    };
    assert_eq!(b.apply(remote(p.id, 1), body("Old", 1)), Applied::Unchanged);
    // Equal timestamps are a no-op, so applying a record twice is idempotent.
    assert_eq!(
        b.apply(remote(p.id, local), body("Same", local)),
        Applied::Unchanged
    );
    assert_eq!(projects::get(&b.db, p.id).unwrap().unwrap().name, "nexum");
    assert_eq!(
        b.apply(remote(p.id, local + 1), body("New", local + 1)),
        Applied::Written
    );
    let got = projects::get(&b.db, p.id).unwrap().unwrap();
    assert_eq!(got.name, "New");
    // An update never touches this device's folder.
    assert_eq!(got.path.as_deref(), Some(Path::new("/code/nexum")));
}

#[test]
fn remote_project_arrives_without_path() {
    let (a, b) = (Device::new(), Device::new());
    let p = projects::add(&a.db, &a.dir.path().join("work")).unwrap();
    assert_eq!(a.ship(&b, p.id, RecordKind::Project), Applied::Written);
    let got = projects::get(&b.db, p.id).unwrap().unwrap();
    assert_eq!(got.name, "work");
    assert_eq!(got.path, None);
    assert_eq!(projects::list(&b.db).unwrap(), vec![got]);
}

#[test]
fn message_duplicate_is_skipped() {
    let (a, b) = (Device::new(), Device::new());
    let s = a.session();
    messages::append(
        &a.db,
        s.id,
        "user",
        &AgentEvent::TextDelta { text: "hi".into() },
    )
    .unwrap();
    let m = first_message_id(&a, s.id);
    a.ship(&b, s.project_id, RecordKind::Project);
    a.ship(&b, s.account_id, RecordKind::Account);
    a.ship(&b, s.id, RecordKind::Session);
    assert_eq!(a.ship(&b, m, RecordKind::Message), Applied::Written);
    assert_eq!(a.ship(&b, m, RecordKind::Message), Applied::Unchanged);
    let got = messages::list(&b.db, s.id).unwrap();
    assert_eq!(got, messages::list(&a.db, s.id).unwrap());
    assert_eq!(got.len(), 1);
}

#[test]
fn orphan_message_is_skipped() {
    let (a, b) = (Device::new(), Device::new());
    let s = a.session();
    messages::append(
        &a.db,
        s.id,
        "user",
        &AgentEvent::TextDelta { text: "hi".into() },
    )
    .unwrap();
    let m = first_message_id(&a, s.id);
    assert_eq!(a.ship(&b, m, RecordKind::Message), Applied::Orphaned);
    assert!(b.state(&format!("orphan:{m}")).is_some());
    assert!(messages::list(&b.db, s.id).unwrap().is_empty());
    let retry = |d: &Device| {
        d.db.tx(|c| Ok(records::retry_orphans(c, d.dir.path())))
            .unwrap()
            .unwrap()
    };
    assert_eq!(retry(&b), 0);
    // A session whose parents haven't arrived is parked too.
    assert_eq!(a.ship(&b, s.id, RecordKind::Session), Applied::Orphaned);
    a.ship(&b, s.project_id, RecordKind::Project);
    a.ship(&b, s.account_id, RecordKind::Account);
    // The session and then its message, in one call.
    assert_eq!(retry(&b), 2);
    assert_eq!(messages::list(&b.db, s.id).unwrap().len(), 1);
    assert!(b.state(&format!("orphan:{m}")).is_none());
    assert!(b.state(&format!("orphan:{}", s.id)).is_none());
}

#[test]
fn remote_account_delete_hides_when_in_use() {
    let b = Device::new();
    let s = b.session();
    assert_eq!(b.delete(s.account_id), Applied::Hidden);
    let hidden: bool =
        b.db.with(|c| {
            c.query_row(
                "SELECT hidden FROM accounts WHERE id = ?1",
                [s.account_id.to_string()],
                |r| r.get(0),
            )
        })
        .unwrap();
    assert!(hidden);
    let unused = accounts::create(&b.db, ClientKind::Claude, "Spare", "#000", None).unwrap();
    assert_eq!(b.delete(unused.id), Applied::Deleted);
    assert!(accounts::get(&b.db, unused.id).unwrap().is_none());
}

#[test]
fn unknown_kind_is_kept_not_fatal() {
    let b = Device::new();
    let id = Uuid::now_v7();
    let body: Body = serde_json::from_str(
        r#"{"v":1,"kind":"widget","deleted":false,"updated_at":5,"fields":{"x":1}}"#,
    )
    .unwrap();
    assert_eq!(body.kind, RecordKind::Unknown);
    assert_eq!(b.apply(remote(id, 5), body), Applied::Unknown);
    assert!(b.state(&format!("unknown:{id}")).is_some());
    // A known kind with fields this version can't read is kept the same way.
    let odd = Body {
        v: 1,
        kind: RecordKind::Account,
        deleted: false,
        updated_at: 5,
        fields: serde_json::json!({ "client": "future_cli", "name": "x" }),
    };
    let id2 = Uuid::now_v7();
    assert_eq!(b.apply(remote(id2, 5), odd), Applied::Unknown);
    assert!(b.state(&format!("unknown:{id2}")).is_some());
    assert!(accounts::list(&b.db).unwrap().is_empty());
}

#[test]
fn project_delete_lists_all_children() {
    let a = Device::new();
    let s = a.session();
    let p = s.project_id;
    messages::append(
        &a.db,
        s.id,
        "user",
        &AgentEvent::TextDelta { text: "hi".into() },
    )
    .unwrap();
    let m = first_message_id(&a, s.id);
    let c = projects::commands::add(&a.db, p, "cargo test").unwrap();
    layouts::save(
        &a.db,
        &Layout {
            project_id: p,
            kind: "one".into(),
            panes: serde_json::json!([]),
        },
    )
    .unwrap();
    let layout_id: Uuid =
        a.db.with(|c| c.query_row("SELECT id FROM layouts", [], |r| r.get::<_, String>(0)))
            .map(|s| Uuid::parse_str(&s).unwrap())
            .unwrap();
    let mut got =
        a.db.with(|conn| records::children(conn, p, RecordKind::Project))
            .unwrap();
    got.sort_by_key(|(id, _)| *id);
    let mut want = vec![
        (s.id, RecordKind::Session),
        (m, RecordKind::Message),
        (c.id, RecordKind::Command),
        (layout_id, RecordKind::Layout),
    ];
    want.sort_by_key(|(id, _)| *id);
    assert_eq!(got, want);
    let of_session =
        a.db.with(|conn| records::children(conn, s.id, RecordKind::Session))
            .unwrap();
    assert_eq!(of_session, vec![(m, RecordKind::Message)]);
}

#[test]
fn apply_never_enqueues() {
    let (a, b) = (Device::new(), Device::new());
    let s = a.session();
    let default = accounts::create(&a.db, ClientKind::Claude, "Default", "#111", None).unwrap();
    messages::append(
        &a.db,
        s.id,
        "user",
        &AgentEvent::TextDelta { text: "hi".into() },
    )
    .unwrap();
    let m = first_message_id(&a, s.id);
    let c = projects::commands::add(&a.db, s.project_id, "cargo test").unwrap();
    layouts::save(
        &a.db,
        &Layout {
            project_id: s.project_id,
            kind: "two".into(),
            panes: serde_json::json!([{ "session": s.id }]),
        },
    )
    .unwrap();
    let layout_id: Uuid =
        a.db.with(|c| c.query_row("SELECT id FROM layouts", [], |r| r.get::<_, String>(0)))
            .map(|s| Uuid::parse_str(&s).unwrap())
            .unwrap();
    for (id, kind) in [
        (s.project_id, RecordKind::Project),
        (s.account_id, RecordKind::Account),
        (default.id, RecordKind::Account),
        (s.id, RecordKind::Session),
        (m, RecordKind::Message),
        (c.id, RecordKind::Command),
        (layout_id, RecordKind::Layout),
    ] {
        assert_eq!(a.ship(&b, id, kind), Applied::Written, "{kind:?}");
    }

    // An account that has its own folder elsewhere gets a fresh one here.
    let acc = accounts::get(&b.db, s.account_id).unwrap().unwrap();
    let dir = acc.config_dir.expect("own folder");
    assert!(dir.starts_with(b.dir.path().join("accounts")) && dir.is_dir());
    // An account on the CLI's default login uses the default login here too.
    assert_eq!(
        accounts::get(&b.db, default.id)
            .unwrap()
            .unwrap()
            .config_dir,
        None
    );
    // A later rename keeps that folder.
    accounts::update(&a.db, s.account_id, "Home", "#222", None).unwrap();
    assert_eq!(
        a.ship(&b, s.account_id, RecordKind::Account),
        Applied::Written
    );
    let acc = accounts::get(&b.db, s.account_id).unwrap().unwrap();
    assert_eq!((acc.name.as_str(), acc.config_dir), ("Home", Some(dir)));

    let got = sessions::get(&b.db, s.id).unwrap().unwrap();
    assert_eq!(got.status, SessionStatus::Stopped);
    assert_eq!((got.worktree_path, got.cli_session_id), (None, None));
    let origin: Option<String> =
        b.db.with(|c| {
            c.query_row(
                "SELECT origin_device FROM sessions WHERE id = ?1",
                [s.id.to_string()],
                |r| r.get(0),
            )
        })
        .unwrap();
    assert_eq!(origin, Some(a.id.to_string()));
    assert_eq!(
        layouts::get(&b.db, s.project_id).unwrap(),
        layouts::get(&a.db, s.project_id).unwrap()
    );
    assert_eq!(
        projects::commands::get(&b.db, c.id)
            .unwrap()
            .unwrap()
            .command,
        "cargo test"
    );

    assert_eq!(b.delete(s.project_id), Applied::Deleted);
    assert!(sessions::get(&b.db, s.id).unwrap().is_none());
    assert_eq!(b.queued(), 0);
}

#[test]
fn header_only_delete_is_refused() {
    let (a, b) = (Device::new(), Device::new());
    let p = projects::add(&a.db, &a.dir.path().join("work")).unwrap();
    a.ship(&b, p.id, RecordKind::Project);
    // The server flips `deleted` on a replayed live ciphertext.
    let body = a.encode(p.id, RecordKind::Project);
    let header = RemoteRecord {
        deleted: true,
        ..remote(p.id, body.updated_at)
    };
    assert!(matches!(
        b.try_apply(header, body),
        Err(SyncError::Invalid(_))
    ));
    assert!(projects::get(&b.db, p.id).unwrap().is_some());
    // The reverse (a sealed deletion shown as live) is refused too.
    let marker = records::encode_deleted(RecordKind::Project, 1);
    assert!(matches!(
        b.try_apply(remote(p.id, 1), marker),
        Err(SyncError::Invalid(_))
    ));
    assert!(projects::get(&b.db, p.id).unwrap().is_some());
}

#[test]
fn replayed_body_with_bumped_header_is_refused() {
    let (a, b) = (Device::new(), Device::new());
    let p = projects::add(&a.db, &a.dir.path().join("work")).unwrap();
    let old = a.encode(p.id, RecordKind::Project);
    a.ship(&b, p.id, RecordKind::Project);
    // A newer local edit on the receiving device.
    projects_rename(&b, p.id, "Renamed", old.updated_at + 10);
    // The server replays the old ciphertext with a header newer than the edit.
    let bumped = remote(p.id, old.updated_at + 1000);
    assert!(matches!(
        b.try_apply(bumped, old),
        Err(SyncError::Invalid(_))
    ));
    assert_eq!(projects::get(&b.db, p.id).unwrap().unwrap().name, "Renamed");
}

/// Renames a project directly, stamping `updated_at` (stands in for a local edit).
fn projects_rename(d: &Device, id: Uuid, name: &str, updated_at: i64) {
    d.db.with(|c| {
        c.execute(
            "UPDATE projects SET name = ?2, updated_at = ?3 WHERE id = ?1",
            rusqlite::params![id.to_string(), name, updated_at],
        )
    })
    .unwrap();
}

#[test]
fn queued_prompt_syncs_after_its_session_and_keeps_its_origin() {
    let (a, b) = (Device::new(), Device::new());
    let s = a.session();
    let q = queue::add(&a.db, s.id, "add tests", 1_800_000_000_000, "five_hour").unwrap();
    // Its session isn't on b yet: parked, not lost.
    assert_eq!(a.ship(&b, q.id, RecordKind::QueueItem), Applied::Orphaned);
    a.ship(&b, s.project_id, RecordKind::Project);
    a.ship(&b, s.account_id, RecordKind::Account);
    a.ship(&b, s.id, RecordKind::Session);
    b.db.tx(|c| Ok(records::retry_orphans(c, b.dir.path())))
        .unwrap()
        .unwrap();
    let got = queue::list(&b.db).unwrap();
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].prompt, "add tests");
    assert_eq!(got[0].run_after, 1_800_000_000_000);
    assert_eq!(got[0].window, "five_hour");
    // Made on a: here it's another device's.
    assert_eq!(got[0].origin_device, Some(a.id));
    assert_eq!(queue::list(&a.db).unwrap()[0].origin_device, None);
}

#[test]
fn deleting_a_session_lists_its_queued_prompts() {
    let a = Device::new();
    let s = a.session();
    let q = queue::add(&a.db, s.id, "later", 1, "seven_day").unwrap();
    let kids =
        a.db.with(|conn| records::children(conn, s.id, RecordKind::Session))
            .unwrap();
    assert!(kids.contains(&(q.id, RecordKind::QueueItem)));
    let of_project =
        a.db.with(|conn| records::children(conn, s.project_id, RecordKind::Project))
            .unwrap();
    assert!(of_project.contains(&(q.id, RecordKind::QueueItem)));
}

#[test]
fn a_queue_deletion_marker_removes_the_item() {
    let (a, b) = (Device::new(), Device::new());
    let s = a.session();
    for (id, kind) in [
        (s.project_id, RecordKind::Project),
        (s.account_id, RecordKind::Account),
        (s.id, RecordKind::Session),
    ] {
        a.ship(&b, id, kind);
    }
    let q = queue::add(&a.db, s.id, "later", 1, "five_hour").unwrap();
    a.ship(&b, q.id, RecordKind::QueueItem);
    assert_eq!(b.delete(q.id), Applied::Deleted);
    assert!(queue::list(&b.db).unwrap().is_empty());
}

#[test]
fn account_icon_and_hand_off_link_travel() {
    let a = Device::new();
    let b = Device::new();
    let s = a.session();
    let next = sessions::create(
        &a.db,
        NewSession {
            project_id: s.project_id,
            account_id: s.account_id,
            client: ClientKind::Claude,
            title: "next".into(),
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
    accounts::update(&a.db, s.account_id, "Work", "#fff", Some("★")).unwrap();
    sessions::set_handed_to(&a.db, s.id, next.id).unwrap();
    for (id, kind) in [
        (s.account_id, RecordKind::Account),
        (s.project_id, RecordKind::Project),
        (next.id, RecordKind::Session),
        (s.id, RecordKind::Session),
    ] {
        a.ship(&b, id, kind);
    }
    let acc = accounts::get(&b.db, s.account_id).unwrap().unwrap();
    assert_eq!(acc.icon.as_deref(), Some("★"));
    assert_eq!(
        sessions::get(&b.db, s.id).unwrap().unwrap().handed_to,
        Some(next.id)
    );
}

#[test]
fn attachment_paths_stay_on_their_device() {
    let (a, b) = (Device::new(), Device::new());
    let s = a.session();
    let att = nexum_lib::attachments::AttachmentRef {
        name: "shot.png".into(),
        mime: "image/png".into(),
        path: Some(a.dir.path().join("attachments/shot.png")),
    };
    let user = AgentEvent::UserMessage {
        text: "look".into(),
        attachments: vec![att],
        from: None,
    };
    messages::append(&a.db, s.id, "user", &user).unwrap();
    let m = first_message_id(&a, s.id);
    a.ship(&b, s.project_id, RecordKind::Project);
    a.ship(&b, s.account_id, RecordKind::Account);
    a.ship(&b, s.id, RecordKind::Session);
    a.ship(&b, m, RecordKind::Message);
    let got = messages::list(&b.db, s.id).unwrap().remove(0).event;
    let AgentEvent::UserMessage { attachments, .. } = got else {
        panic!("{got:?}")
    };
    assert_eq!(attachments[0].name, "shot.png");
    assert_eq!(attachments[0].path, None, "a local path must not sync");
}

#[test]
fn messages_without_attachments_sync_unchanged() {
    let (a, b) = (Device::new(), Device::new());
    let s = a.session();
    // A user message stored before attachments existed has no such key.
    a.db.with(|c| {
        c.execute(
            "INSERT INTO messages (id, session_id, seq, role, kind, payload_json, created_at)
             VALUES (?1, ?2, 1, 'user', 'user_message', '{\"type\":\"user_message\",\"text\":\"hi\"}', 5)",
            [Uuid::now_v7().to_string(), s.id.to_string()],
        )
    })
    .unwrap();
    let m = first_message_id(&a, s.id);
    a.ship(&b, s.project_id, RecordKind::Project);
    a.ship(&b, s.account_id, RecordKind::Account);
    a.ship(&b, s.id, RecordKind::Session);
    a.ship(&b, m, RecordKind::Message);
    let got = messages::list(&b.db, s.id).expect("history still loads");
    assert!(matches!(&got[0].event, AgentEvent::UserMessage { text, .. } if text == "hi"));
}

#[test]
fn a_side_chats_link_travels_and_its_clearing_too() {
    let a = Device::new();
    let b = Device::new();
    let main = a.session();
    let side = sessions::create(
        &a.db,
        NewSession {
            project_id: main.project_id,
            account_id: main.account_id,
            client: ClientKind::Claude,
            title: "side".into(),
            model: None,
            worktree_path: None,
            branch: None,
            effort: None,
            permission_mode: None,
            use_worktree: false,
            parent_session_id: Some(main.id),
        },
    )
    .unwrap();
    for (id, kind) in [
        (main.account_id, RecordKind::Account),
        (main.project_id, RecordKind::Project),
        (main.id, RecordKind::Session),
        (side.id, RecordKind::Session),
    ] {
        a.ship(&b, id, kind);
    }
    let got = |b: &Device| sessions::get(&b.db, side.id).unwrap().unwrap();
    assert_eq!(got(&b).parent_session_id, Some(main.id));
    sessions::clear_parent(&a.db, side.id).unwrap();
    a.ship(&b, side.id, RecordKind::Session);
    assert_eq!(got(&b).parent_session_id, None);
}
