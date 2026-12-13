//! First-join merge (`sync::merge`): a device that had data before joining
//! pairs its projects and accounts with same-named synced ones, moves the
//! children under the synced record and deletes its local duplicate.

mod sync_support;

use std::path::Path;
use std::sync::Arc;

use nexum_lib::adapters::ClientKind;
use nexum_lib::events::AgentEvent;
use nexum_lib::sessions::{self, NewSession, messages};
use nexum_lib::storage::Db;
use nexum_lib::sync::merge::{self, MergeKind, MergePair};
use nexum_lib::sync::outbox;
use nexum_lib::{accounts, projects};
use sync_support::{KEY, tmp_path};
use uuid::Uuid;

/// A joining device: local data, the local snapshot, then synced rows with
/// the same names arriving as a pull would store them (no path or folder).
struct Joined {
    _dir: tempfile::TempDir,
    db: Arc<Db>,
    local_project: Uuid,
    local_account: Uuid,
    remote_project: Uuid,
    remote_account: Uuid,
    session: Uuid,
    local_path: std::path::PathBuf,
}

fn joined() -> Joined {
    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(Db::open(&dir.path().join("n.db"), &KEY).unwrap());
    let local_path = tmp_path("App");
    let p = projects::add(&db, &local_path).unwrap();
    let a = accounts::create(
        &db,
        ClientKind::Claude,
        "Work",
        "#fff",
        Some(dir.path().join("acct")),
    )
    .unwrap();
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
    messages::append(
        &db,
        s.id,
        "user",
        &AgentEvent::TextDelta { text: "hi".into() },
    )
    .unwrap();

    // Join: capture on, local ids remembered, then the synced rows arrive.
    db.with(|c| {
        outbox::set_enabled(c, true)?;
        merge::mark_local(c)
    })
    .unwrap();
    let (rp, ra) = (Uuid::now_v7(), Uuid::now_v7());
    db.with(|c| {
        c.execute(
            "INSERT INTO projects (id, name, path, created_at, updated_at) VALUES (?1, ?2, NULL, 1, 1)",
            rusqlite::params![rp.to_string(), p.name.to_lowercase()],
        )?;
        c.execute(
            "INSERT INTO accounts (id, client, name, color, config_dir, created_at, updated_at)
             VALUES (?1, 'claude', 'WORK', '#000', NULL, 1, 1)",
            [ra.to_string()],
        )?;
        // A synced project with another name is never a candidate.
        c.execute(
            "INSERT INTO projects (id, name, path, created_at, updated_at) VALUES (?1, 'Other', NULL, 1, 1)",
            [Uuid::now_v7().to_string()],
        )
    })
    .unwrap();
    Joined {
        _dir: dir,
        db,
        local_project: p.id,
        local_account: a.id,
        remote_project: rp,
        remote_account: ra,
        session: s.id,
        local_path,
    }
}

fn picks(j: &Joined) -> Vec<MergePair> {
    let mut c = j.db.with(merge::candidates).unwrap();
    c.sort_by_key(|p| p.kind == MergeKind::Account);
    c
}

/// `(project_id, account_id)` of the session.
fn parents(j: &Joined) -> (String, String) {
    j.db.with(|c| {
        c.query_row(
            "SELECT project_id, account_id FROM sessions WHERE id = ?1",
            [j.session.to_string()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
    })
    .unwrap()
}

fn exists(db: &Db, table: &str, id: Uuid) -> bool {
    db.with(|c| {
        c.query_row(
            &format!("SELECT count(*) FROM {table} WHERE id = ?1"),
            [id.to_string()],
            |r| r.get::<_, i64>(0),
        )
    })
    .unwrap()
        == 1
}

#[test]
fn same_name_projects_are_candidates() {
    let j = joined();
    let c = picks(&j);
    assert_eq!(
        c,
        vec![
            MergePair {
                kind: MergeKind::Project,
                local: j.local_project,
                remote: j.remote_project,
                name: projects::get(&j.db, j.local_project).unwrap().unwrap().name,
            },
            MergePair {
                kind: MergeKind::Account,
                local: j.local_account,
                remote: j.remote_account,
                name: "Work".into(),
            },
        ]
    );
}

#[test]
fn merge_moves_sessions_and_messages() {
    let j = joined();
    merge::merge(&j.db, &picks(&j)).unwrap();
    assert_eq!(
        parents(&j),
        (j.remote_project.to_string(), j.remote_account.to_string())
    );
    assert_eq!(messages::list(&j.db, j.session).unwrap().len(), 1);
    assert!(!exists(&j.db, "projects", j.local_project));
    assert!(!exists(&j.db, "accounts", j.local_account));
    // The local duplicate goes out as a deletion marker; everything else uploads.
    let deleted: bool =
        j.db.with(|c| {
            c.query_row(
                "SELECT deleted FROM sync_outbox WHERE record_id = ?1",
                [j.local_project.to_string()],
                |r| r.get(0),
            )
        })
        .unwrap();
    assert!(deleted);
    let queued_session: i64 =
        j.db.with(|c| {
            c.query_row(
                "SELECT count(*) FROM sync_outbox WHERE record_id = ?1 AND deleted = 0",
                [j.session.to_string()],
                |r| r.get(0),
            )
        })
        .unwrap();
    assert_eq!(queued_session, 1);
    // Done: no candidates are offered again.
    assert!(j.db.with(merge::candidates).unwrap().is_empty());
}

#[test]
fn merge_keeps_local_path_and_config_dir() {
    let j = joined();
    let dir = accounts::list(&j.db)
        .unwrap()
        .into_iter()
        .find(|a| a.id == j.local_account)
        .unwrap()
        .config_dir;
    merge::merge(&j.db, &picks(&j)).unwrap();
    let p = projects::get(&j.db, j.remote_project).unwrap().unwrap();
    assert_eq!(p.path.as_deref(), Some(Path::new(&j.local_path)));
    let a = accounts::list(&j.db)
        .unwrap()
        .into_iter()
        .find(|a| a.id == j.remote_account)
        .unwrap();
    assert_eq!(a.config_dir, dir);
}

#[test]
fn failed_merge_leaves_data_unchanged() {
    let j = joined();
    let mut p = picks(&j);
    // The second pick names a synced record that doesn't exist: it fails
    // after the first pick was already applied inside the transaction.
    p[1].remote = Uuid::now_v7();
    assert!(merge::merge(&j.db, &p).is_err());
    assert_eq!(
        parents(&j),
        (j.local_project.to_string(), j.local_account.to_string())
    );
    assert!(exists(&j.db, "projects", j.local_project));
    assert_eq!(
        projects::get(&j.db, j.remote_project)
            .unwrap()
            .unwrap()
            .path,
        None
    );
    assert_eq!(picks(&j).len(), 2, "still offered");
}

#[test]
fn unpicked_pairs_stay_separate() {
    let j = joined();
    let only_project: Vec<MergePair> = picks(&j)
        .into_iter()
        .filter(|p| p.kind == MergeKind::Project)
        .collect();
    merge::merge(&j.db, &only_project).unwrap();
    assert_eq!(
        parents(&j),
        (j.remote_project.to_string(), j.local_account.to_string())
    );
    assert!(exists(&j.db, "accounts", j.local_account));
    assert!(exists(&j.db, "accounts", j.remote_account));
}
