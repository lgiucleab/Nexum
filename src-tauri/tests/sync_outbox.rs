//! Change capture for sync: every write to a synced field queues its record in
//! `sync_outbox` (once, in the same transaction, stamping `updated_at`), local-only
//! fields never do, nothing is queued while sync is off, and migration 5 keeps
//! every existing row.

use nexum_lib::adapters::ClientKind;
use nexum_lib::events::AgentEvent;
use nexum_lib::layouts::{self, Layout};
use nexum_lib::sessions::{self, NewSession, SessionMode, SessionStatus, messages};
use nexum_lib::storage::{Db, migrations};
use nexum_lib::sync::outbox;
use nexum_lib::{accounts, projects};
use rusqlite::Connection;
use std::path::Path;
use uuid::Uuid;

const KEY: [u8; 32] = [7; 32];

/// A fresh database in a temporary folder, with sync on or off.
fn db(sync_on: bool) -> (tempfile::TempDir, Db) {
    let d = tempfile::tempdir().unwrap();
    let db = Db::open(&d.path().join("n.db"), &KEY).unwrap();
    db.with(|c| outbox::set_enabled(c, sync_on)).unwrap();
    (d, db)
}

/// Every queued entry as (record id, kind text, deleted), ordered by id.
fn queued(db: &Db) -> Vec<(String, String, bool)> {
    db.with(|c| {
        let mut st =
            c.prepare("SELECT record_id, kind, deleted FROM sync_outbox ORDER BY record_id")?;
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect()
    })
    .unwrap()
}

/// Empties the outbox, so the next write's entries can be checked alone.
fn drain(db: &Db) {
    db.with(|c| c.execute("DELETE FROM sync_outbox", []))
        .unwrap();
}

/// `updated_at` of one row.
fn updated_at(db: &Db, table: &str, id: Uuid) -> i64 {
    db.with(|c| {
        c.query_row(
            &format!("SELECT updated_at FROM {table} WHERE id = ?1"),
            [id.to_string()],
            |r| r.get(0),
        )
    })
    .unwrap()
}

/// Asserts the outbox holds exactly one entry, for `id`, then empties it.
fn expect_one(db: &Db, id: Uuid, kind: &str, deleted: bool) {
    assert_eq!(
        queued(db),
        vec![(id.to_string(), kind.to_string(), deleted)]
    );
    drain(db);
}

/// A project, an account and a session.
fn session(db: &Db) -> sessions::Session {
    let p = projects::add(db, &std::env::temp_dir().join(Uuid::now_v7().to_string())).unwrap();
    let a = accounts::create(db, ClientKind::Claude, "Work", "#fff", None).unwrap();
    sessions::create(
        db,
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

#[test]
fn each_synced_write_enqueues_once() {
    let (_d, db) = db(true);

    let a = accounts::create(&db, ClientKind::Claude, "Work", "#fff", None).unwrap();
    expect_one(&db, a.id, "account", false);
    assert!(updated_at(&db, "accounts", a.id) > 0);
    accounts::update(&db, a.id, "Home", "#000", None).unwrap();
    expect_one(&db, a.id, "account", false);

    let p = projects::add(&db, Path::new("/code/nexum")).unwrap();
    expect_one(&db, p.id, "project", false);
    assert!(updated_at(&db, "projects", p.id) > 0);

    let c = projects::commands::add(&db, p.id, "cargo test").unwrap();
    expect_one(&db, c.id, "command", false);
    assert!(updated_at(&db, "commands", c.id) > 0);

    let s = sessions::create(
        &db,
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
    .unwrap();
    expect_one(&db, s.id, "session", false);
    db.with(|c| c.execute("UPDATE sessions SET updated_at = 0", []))
        .unwrap();
    sessions::set_title(&db, s.id, "Fix PATH").unwrap();
    expect_one(&db, s.id, "session", false);
    assert!(updated_at(&db, "sessions", s.id) > 0);
    sessions::set_options(&db, s.id, Some("opus".into()), None, None).unwrap();
    expect_one(&db, s.id, "session", false);
    sessions::set_mode(&db, s.id, SessionMode::Cli).unwrap();
    expect_one(&db, s.id, "session", false);

    messages::append(
        &db,
        s.id,
        "user",
        &AgentEvent::TextDelta { text: "hi".into() },
    )
    .unwrap();
    let q = queued(&db);
    assert_eq!(q.len(), 1);
    assert_eq!((q[0].1.as_str(), q[0].2), ("message", false));
    drain(&db);

    layouts::save(
        &db,
        &Layout {
            project_id: p.id,
            kind: "two".into(),
            panes: serde_json::json!([null, null]),
        },
    )
    .unwrap();
    let layout_id: String = db
        .with(|c| c.query_row("SELECT id FROM layouts", [], |r| r.get(0)))
        .unwrap();
    let layout_id = Uuid::parse_str(&layout_id).unwrap();
    expect_one(&db, layout_id, "layout", false);
    assert!(updated_at(&db, "layouts", layout_id) > 0);

    projects::commands::remove(&db, c.id).unwrap();
    expect_one(&db, c.id, "command", true);

    // An account with sessions can't be removed; a fresh one can.
    let b = accounts::create(&db, ClientKind::Codex, "Other", "#fff", None).unwrap();
    drain(&db);
    accounts::remove(&db, b.id).unwrap();
    expect_one(&db, b.id, "account", true);

    // Removing a project queues a deletion marker for it and every synced
    // child, whose ids the cascade would otherwise destroy.
    let c2 = projects::commands::add(&db, p.id, "ls").unwrap();
    let message_id: String = db
        .with(|c| c.query_row("SELECT id FROM messages", [], |r| r.get(0)))
        .unwrap();
    drain(&db);
    projects::remove(&db, p.id).unwrap();
    let mut want = vec![
        (p.id.to_string(), "project".to_string(), true),
        (s.id.to_string(), "session".to_string(), true),
        (message_id, "message".to_string(), true),
        (c2.id.to_string(), "command".to_string(), true),
        (layout_id.to_string(), "layout".to_string(), true),
    ];
    want.sort();
    assert_eq!(queued(&db), want);
    drain(&db);

    // Removing something already gone queues nothing.
    projects::remove(&db, p.id).unwrap();
    assert!(queued(&db).is_empty());
}

#[test]
fn local_only_fields_do_not_enqueue() {
    let (_d, db) = db(true);
    let s = session(&db);
    drain(&db);
    sessions::set_status(&db, s.id, SessionStatus::Running).unwrap();
    sessions::set_cli_session_id(&db, s.id, Some("abc")).unwrap();
    sessions::clear_worktree(&db, s.id).unwrap();
    assert!(queued(&db).is_empty());
}

#[test]
fn nothing_enqueues_while_sync_is_off() {
    let (_d, db) = db(false);
    let s = session(&db);
    sessions::set_title(&db, s.id, "x").unwrap();
    messages::append(
        &db,
        s.id,
        "user",
        &AgentEvent::TextDelta { text: "hi".into() },
    )
    .unwrap();
    projects::remove(&db, s.project_id).unwrap();
    assert!(queued(&db).is_empty());
    assert!(!db.with(outbox::is_enabled).unwrap());
}

#[test]
fn migration_keeps_existing_projects() {
    let d = tempfile::tempdir().unwrap();
    let path = d.path().join("n.db");
    // A version-4 database with a project and rows that cascade from it.
    {
        let c = Connection::open(&path).unwrap();
        c.execute_batch(&format!("PRAGMA key = \"x'{}'\";", hex::encode(KEY)))
            .unwrap();
        c.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for sql in &migrations::MIGRATIONS[..4] {
            c.execute_batch(sql).unwrap();
        }
        c.execute_batch(
            "PRAGMA user_version = 4;
             INSERT INTO projects (id, name, path, created_at) VALUES ('p', 'nexum', '/code/nexum', 5);
             INSERT INTO accounts (id, client, name, color, config_dir, created_at)
                 VALUES ('a', 'claude', 'Work', '#fff', NULL, 5);
             INSERT INTO sessions (id, project_id, account_id, client, title, mode, status, created_at)
                 VALUES ('s', 'p', 'a', 'claude', 't', 'chat', 'stopped', 5);
             INSERT INTO messages (id, session_id, seq, role, kind, payload_json, created_at)
                 VALUES ('m', 's', 1, 'user', 'text', '{}', 5);
             INSERT INTO commands (id, project_id, command, created_at) VALUES ('c', 'p', 'ls', 5);
             INSERT INTO layouts (id, project_id, kind, panes_json) VALUES ('l', 'p', 'one', '[]');",
        )
        .unwrap();
    }

    let db = Db::open(&path, &KEY).unwrap();
    let count = |table: &str| -> i64 {
        db.with(|c| c.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)))
            .unwrap()
    };
    for table in ["projects", "sessions", "messages", "commands", "layouts"] {
        assert_eq!(count(table), 1, "{table} lost rows");
    }
    let (name, p): (String, Option<String>) = db
        .with(|c| {
            c.query_row("SELECT name, path FROM projects", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
        })
        .unwrap();
    assert_eq!(
        (name.as_str(), p.as_deref()),
        ("nexum", Some("/code/nexum"))
    );
    let fk: bool = db
        .with(|c| c.query_row("PRAGMA foreign_keys", [], |r| r.get(0)))
        .unwrap();
    assert!(fk, "foreign keys left off");
    assert_eq!(
        db.with(|c| c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)))
            .unwrap(),
        migrations::LATEST
    );
    // The path is nullable now (a project synced from another device).
    db.with(|c| {
        c.execute(
            "INSERT INTO projects (id, name, path, created_at) VALUES ('q', 'remote', NULL, 6)",
            [],
        )
    })
    .unwrap();
    // And the cascade still works after the rebuild.
    db.with(|c| c.execute("DELETE FROM projects WHERE id = 'p'", []))
        .unwrap();
    assert_eq!(count("sessions"), 0);
}
