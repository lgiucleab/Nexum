//! Sessions: one conversation with one CLI, account and project. This module
//! is the stored record; `service` runs the live CLI process behind it.

pub mod messages;
pub mod rules;
pub mod service;

use crate::adapters::ClientKind;
use crate::storage::{
    Db, StorageError, enum_from, enum_text, next_stamp, now_ms, path_text, uuid_from,
};
use crate::sync::outbox::{self, RecordKind};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use uuid::Uuid;

/// Which view the session was last shown in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionMode {
    Chat,
    Cli,
}

/// Whether a CLI process is working on the session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionStatus {
    /// A process is up and waiting for the next message.
    Idle,
    /// A turn is in progress.
    Running,
    /// No process; the next message resumes the conversation.
    Stopped,
    /// The last process ended mid-turn.
    Error,
}

/// A session as the UI sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: Uuid,
    pub project_id: Uuid,
    pub account_id: Uuid,
    pub client: ClientKind,
    pub title: String,
    pub model: Option<String>,
    pub mode: SessionMode,
    pub worktree_path: Option<PathBuf>,
    pub branch: Option<String>,
    /// The CLI's own conversation id, what `--resume` needs.
    pub cli_session_id: Option<String>,
    pub status: SessionStatus,
    pub created_at: i64,
    /// Reasoning effort passed to the CLI; None = its default.
    pub effort: Option<String>,
    /// Permission mode passed to the CLI; None = its default.
    pub permission_mode: Option<String>,
    /// The device a synced session was made on; None = made on this one.
    /// Such a session is read-only here (see "Continue here").
    pub origin_device: Option<Uuid>,
    /// The session this one was handed off to, if any.
    pub handed_to: Option<Uuid>,
    /// A side chat's main chat; None = an ordinary chat.
    pub parent_session_id: Option<Uuid>,
    /// When the newest stored message was written (Unix ms); None = no messages yet.
    /// Computed on read, never stored.
    pub last_activity_at: Option<i64>,
}

/// What the caller chooses when creating a session.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewSession {
    pub project_id: Uuid,
    pub account_id: Uuid,
    pub client: ClientKind,
    pub title: String,
    pub model: Option<String>,
    #[serde(default)]
    pub worktree_path: Option<PathBuf>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub permission_mode: Option<String>,
    /// Work in a new git worktree on its own `nexum/` branch.
    #[serde(default)]
    pub use_worktree: bool,
    /// Makes a side chat of this main chat (see `SessionService::create`).
    #[serde(default)]
    pub parent_session_id: Option<Uuid>,
}

const COLUMNS: &str = "id, project_id, account_id, client, title, model, mode, worktree_path, branch, cli_session_id, status, created_at, effort, permission_mode, origin_device, handed_to, parent_session_id";

/// `COLUMNS` plus the computed last-activity time, for reads (not for INSERT).
/// The newest message by `seq` walks the UNIQUE(session_id, seq) index instead
/// of scanning every message of the session.
const SELECT: &str = "id, project_id, account_id, client, title, model, mode, worktree_path, branch, cli_session_id, status, created_at, effort, permission_mode, origin_device, handed_to, parent_session_id, (SELECT created_at FROM messages WHERE session_id = sessions.id ORDER BY seq DESC LIMIT 1)";

/// Maps a row of `SELECT {SELECT}`.
fn row(r: &rusqlite::Row) -> rusqlite::Result<Session> {
    Ok(Session {
        id: uuid_from(&r.get::<_, String>(0)?)?,
        project_id: uuid_from(&r.get::<_, String>(1)?)?,
        account_id: uuid_from(&r.get::<_, String>(2)?)?,
        client: enum_from(&r.get::<_, String>(3)?)?,
        title: r.get(4)?,
        model: r.get(5)?,
        mode: enum_from(&r.get::<_, String>(6)?)?,
        worktree_path: r.get::<_, Option<String>>(7)?.map(PathBuf::from),
        branch: r.get(8)?,
        cli_session_id: r.get(9)?,
        status: enum_from(&r.get::<_, String>(10)?)?,
        created_at: r.get(11)?,
        effort: r.get(12)?,
        permission_mode: r.get(13)?,
        origin_device: r
            .get::<_, Option<String>>(14)?
            .map(|t| uuid_from(&t))
            .transpose()?,
        handed_to: r
            .get::<_, Option<String>>(15)?
            .map(|t| uuid_from(&t))
            .transpose()?,
        parent_session_id: r
            .get::<_, Option<String>>(16)?
            .map(|t| uuid_from(&t))
            .transpose()?,
        last_activity_at: r.get(17)?,
    })
}

/// Creates a session in chat mode, stopped (no process until the first message).
pub fn create(db: &Db, new: NewSession) -> Result<Session, StorageError> {
    let s = Session {
        id: Uuid::now_v7(),
        project_id: new.project_id,
        account_id: new.account_id,
        client: new.client,
        title: new.title,
        model: new.model,
        mode: SessionMode::Chat,
        worktree_path: new.worktree_path,
        branch: new.branch,
        cli_session_id: None,
        status: SessionStatus::Stopped,
        created_at: now_ms(),
        effort: new.effort,
        permission_mode: new.permission_mode,
        origin_device: None,
        handed_to: None,
        parent_session_id: new.parent_session_id,
        last_activity_at: None,
    };
    db.tx(|c| {
        let wt = s.worktree_path.as_deref().map(path_text).transpose()?;
        c.execute(
            &format!("INSERT INTO sessions ({COLUMNS}, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, NULL, NULL, ?15, ?12)"),
            params![
                s.id.to_string(),
                s.project_id.to_string(),
                s.account_id.to_string(),
                enum_text(&s.client),
                s.title,
                s.model,
                enum_text(&s.mode),
                wt,
                s.branch,
                s.cli_session_id,
                enum_text(&s.status),
                s.created_at,
                s.effort,
                s.permission_mode,
                s.parent_session_id.map(|u| u.to_string())
            ],
        )?;
        outbox::enqueue(c, s.id, RecordKind::Session, false)
    })?;
    Ok(s)
}

/// Deletes a session and its history (and tells sync it is gone). Only for
/// undoing a creation that failed half-way; sessions are otherwise kept.
pub fn delete(db: &Db, id: Uuid) -> Result<(), StorageError> {
    db.tx(|c| {
        c.execute("DELETE FROM sessions WHERE id = ?1", [id.to_string()])?;
        outbox::enqueue(c, id, RecordKind::Session, true)
    })
}

/// A project's sessions, oldest first.
pub fn list(db: &Db, project_id: Uuid) -> Result<Vec<Session>, StorageError> {
    db.with(|c| {
        let mut st = c.prepare(&format!(
            "SELECT {SELECT} FROM sessions WHERE project_id = ?1 ORDER BY created_at, id"
        ))?;
        st.query_map([project_id.to_string()], row)?.collect()
    })
}

/// One session, if it exists.
pub fn get(db: &Db, id: Uuid) -> Result<Option<Session>, StorageError> {
    db.with(|c| {
        c.query_row(
            &format!("SELECT {SELECT} FROM sessions WHERE id = ?1"),
            [id.to_string()],
            row,
        )
        .optional()
    })
}

/// Records (or clears) the CLI's conversation id. Local only: never synced.
pub fn set_cli_session_id(db: &Db, id: Uuid, cli_id: Option<&str>) -> Result<(), StorageError> {
    set(db, id, "cli_session_id", cli_id.map(str::to_string), false)
}

/// Records whether the session is shown as a chat or in the CLI view.
/// Synced: the spec keeps only `status`, `cli_session_id` and
/// `worktree_path` local.
pub fn set_mode(db: &Db, id: Uuid, mode: SessionMode) -> Result<(), StorageError> {
    set(db, id, "mode", Some(enum_text(&mode)), true)
}

/// Records the session's status. Local only: never synced.
pub fn set_status(db: &Db, id: Uuid, status: SessionStatus) -> Result<(), StorageError> {
    set(db, id, "status", Some(enum_text(&status)), false)
}

/// Records that the session was handed off to `to`. Synced.
pub fn set_handed_to(db: &Db, id: Uuid, to: Uuid) -> Result<(), StorageError> {
    set(db, id, "handed_to", Some(to.to_string()), true)
}

/// Turns a side chat into an ordinary chat ("Open as chat"). Synced.
pub fn clear_parent(db: &Db, id: Uuid) -> Result<(), StorageError> {
    set(db, id, "parent_session_id", None, true)
}

/// Renames the session.
pub fn set_title(db: &Db, id: Uuid, title: &str) -> Result<(), StorageError> {
    set(db, id, "title", Some(title.to_string()), true)
}

/// Sets the options the CLI is started with; they apply from the next spawn.
pub fn set_options(
    db: &Db,
    id: Uuid,
    model: Option<String>,
    effort: Option<String>,
    permission_mode: Option<String>,
) -> Result<(), StorageError> {
    db.tx(|c| {
        let n = c.execute(
            "UPDATE sessions SET model = ?2, effort = ?3, permission_mode = ?4, updated_at = ?5 WHERE id = ?1",
            params![
                id.to_string(),
                model,
                effort,
                permission_mode,
                next_stamp(c, "sessions", "id", &id.to_string())?
            ],
        )?;
        if n > 0 {
            outbox::enqueue(c, id, RecordKind::Session, false)?;
        }
        Ok(())
    })?;
    Ok(())
}

/// Forgets a removed worktree: its folder, its branch, and the CLI's
/// conversation id (the conversation lived in that folder, so it can't resume).
/// Local only: the worktree is per device, so nothing is queued.
pub fn clear_worktree(db: &Db, id: Uuid) -> Result<(), StorageError> {
    db.with(|c| {
        c.execute(
            "UPDATE sessions SET worktree_path = NULL, branch = NULL, cli_session_id = NULL WHERE id = ?1",
            [id.to_string()],
        )
    })?;
    Ok(())
}

/// Sets one text column. `column` is always a literal from this module.
/// `synced` columns also stamp `updated_at` and queue the session for sync.
fn set(
    db: &Db,
    id: Uuid,
    column: &str,
    value: Option<String>,
    synced: bool,
) -> Result<(), StorageError> {
    db.tx(|c| {
        if !synced {
            c.execute(
                &format!("UPDATE sessions SET {column} = ?2 WHERE id = ?1"),
                params![id.to_string(), value],
            )?;
            return Ok(());
        }
        let n = c.execute(
            &format!("UPDATE sessions SET {column} = ?2, updated_at = ?3 WHERE id = ?1"),
            params![
                id.to_string(),
                value,
                next_stamp(c, "sessions", "id", &id.to_string())?
            ],
        )?;
        if n > 0 {
            outbox::enqueue(c, id, RecordKind::Session, false)?;
        }
        Ok(())
    })
}

/// Test fixtures shared by the session modules.
#[cfg(test)]
pub(crate) mod fixture {
    use super::*;

    /// A project, an account and a session in `db`.
    pub fn session(db: &Db) -> Session {
        let p = crate::projects::add(db, &std::env::temp_dir().join(Uuid::now_v7().to_string()))
            .unwrap();
        let a = crate::accounts::create(db, ClientKind::Claude, "Work", "#fff", None).unwrap();
        create(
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_db;

    #[test]
    fn list_reports_last_activity() {
        let (_d, db) = test_db();
        let s = fixture::session(&db);
        let none = list(&db, s.project_id).unwrap();
        assert_eq!(none[0].last_activity_at, None);
        db.with(|c| {
            c.execute_batch(&format!(
                "INSERT INTO messages VALUES ('m1','{id}',1,'assistant','text','{{}}',100);
                 INSERT INTO messages VALUES ('m2','{id}',2,'assistant','text','{{}}',250);",
                id = s.id
            ))
        })
        .unwrap();
        assert_eq!(
            list(&db, s.project_id).unwrap()[0].last_activity_at,
            Some(250)
        );
    }

    #[test]
    fn set_options_round_trips() {
        let (_d, db) = test_db();
        let s = fixture::session(&db);
        assert_eq!(
            (s.effort.as_deref(), s.permission_mode.as_deref()),
            (None, None)
        );
        set_options(
            &db,
            s.id,
            Some("opus".into()),
            Some("high".into()),
            Some("acceptEdits".into()),
        )
        .unwrap();
        let got = get(&db, s.id).unwrap().unwrap();
        assert_eq!(got.model.as_deref(), Some("opus"));
        assert_eq!(got.effort.as_deref(), Some("high"));
        assert_eq!(got.permission_mode.as_deref(), Some("acceptEdits"));
    }

    #[test]
    fn a_side_chat_keeps_its_parent_until_opened_as_chat() {
        let (_d, db) = test_db();
        let main = fixture::session(&db);
        assert_eq!(main.parent_session_id, None);
        let side = create(
            &db,
            NewSession {
                project_id: main.project_id,
                account_id: main.account_id,
                client: ClientKind::Claude,
                title: "q".into(),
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
        assert_eq!(side.parent_session_id, Some(main.id));
        assert_eq!(
            get(&db, side.id).unwrap().unwrap().parent_session_id,
            Some(main.id)
        );
        clear_parent(&db, side.id).unwrap();
        assert_eq!(get(&db, side.id).unwrap().unwrap().parent_session_id, None);
    }

    #[test]
    fn session_create_and_update() {
        let (_d, db) = test_db();
        let s = fixture::session(&db);
        assert_eq!(s.status, SessionStatus::Stopped);
        set_cli_session_id(&db, s.id, Some("abc")).unwrap();
        set_status(&db, s.id, SessionStatus::Running).unwrap();
        set_title(&db, s.id, "Fix PATH").unwrap();
        let got = get(&db, s.id).unwrap().unwrap();
        assert_eq!(got.cli_session_id.as_deref(), Some("abc"));
        assert_eq!(got.status, SessionStatus::Running);
        assert_eq!(got.title, "Fix PATH");
        assert_eq!(list(&db, s.project_id).unwrap(), vec![got]);
        set_cli_session_id(&db, s.id, None).unwrap();
        assert_eq!(get(&db, s.id).unwrap().unwrap().cli_session_id, None);
    }
}
