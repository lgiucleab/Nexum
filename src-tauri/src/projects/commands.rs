//! Saved commands: command lines a project keeps (e.g. `bun run tauri dev`),
//! run on demand in the project folder through the user's shell.

use crate::storage::{Db, StorageError, now_ms, uuid_from};
use crate::sync::outbox::{self, RecordKind};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// A command line saved in a project.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedCommand {
    pub id: Uuid,
    pub project_id: Uuid,
    pub command: String,
    pub created_at: i64,
}

/// Maps a row of `SELECT id, project_id, command, created_at`.
fn row(r: &rusqlite::Row) -> rusqlite::Result<SavedCommand> {
    Ok(SavedCommand {
        id: uuid_from(&r.get::<_, String>(0)?)?,
        project_id: uuid_from(&r.get::<_, String>(1)?)?,
        command: r.get(2)?,
        created_at: r.get(3)?,
    })
}

/// Saves `command` in the project.
pub fn add(db: &Db, project_id: Uuid, command: &str) -> Result<SavedCommand, StorageError> {
    let c = SavedCommand {
        id: Uuid::now_v7(),
        project_id,
        command: command.to_string(),
        created_at: now_ms(),
    };
    db.tx(|conn| {
        conn.execute(
            "INSERT INTO commands (id, project_id, command, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?4)",
            params![
                c.id.to_string(),
                project_id.to_string(),
                c.command,
                c.created_at
            ],
        )?;
        outbox::enqueue(conn, c.id, RecordKind::Command, false)
    })?;
    Ok(c)
}

/// The project's commands, oldest first.
pub fn list(db: &Db, project_id: Uuid) -> Result<Vec<SavedCommand>, StorageError> {
    db.with(|c| {
        let mut st = c.prepare(
            "SELECT id, project_id, command, created_at FROM commands
             WHERE project_id = ?1 ORDER BY created_at, id",
        )?;
        st.query_map([project_id.to_string()], row)?.collect()
    })
}

/// One command, if it exists.
pub fn get(db: &Db, id: Uuid) -> Result<Option<SavedCommand>, StorageError> {
    db.with(|c| {
        c.query_row(
            "SELECT id, project_id, command, created_at FROM commands WHERE id = ?1",
            [id.to_string()],
            row,
        )
        .optional()
    })
}

/// Forgets a saved command.
pub fn remove(db: &Db, id: Uuid) -> Result<(), StorageError> {
    db.tx(|c| {
        // Queued first: the marker's stamp builds on the row's stored version.
        outbox::enqueue(c, id, RecordKind::Command, true)?;
        c.execute("DELETE FROM commands WHERE id = ?1", [id.to_string()])?;
        Ok(())
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_db;

    #[test]
    fn commands_round_trip_and_cascade() {
        let (_d, db) = test_db();
        let p = crate::projects::add(
            &db,
            &std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()),
        )
        .unwrap();
        let a = add(&db, p.id, "bun run tauri dev").unwrap();
        let b = add(&db, p.id, "cargo test").unwrap();
        assert_eq!(list(&db, p.id).unwrap(), vec![a.clone(), b.clone()]);
        assert_eq!(get(&db, a.id).unwrap(), Some(a.clone()));
        remove(&db, a.id).unwrap();
        assert_eq!(list(&db, p.id).unwrap(), vec![b]);
        crate::projects::remove(&db, p.id).unwrap();
        assert!(list(&db, p.id).unwrap().is_empty());
    }
}
