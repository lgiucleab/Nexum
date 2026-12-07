//! Projects: folders the user works on. One row per folder.

pub mod commands;

use crate::storage::{Db, StorageError, now_ms, path_text, uuid_from};
use crate::sync::outbox::{self, RecordKind};
use crate::sync::records;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// A project as the UI sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: Uuid,
    pub name: String,
    /// `None` = synced from another device, no folder chosen here yet.
    pub path: Option<PathBuf>,
    pub created_at: i64,
}

/// Maps a row of `SELECT id, name, path, created_at`.
fn row(r: &rusqlite::Row) -> rusqlite::Result<Project> {
    Ok(Project {
        id: uuid_from(&r.get::<_, String>(0)?)?,
        name: r.get(1)?,
        path: r.get::<_, Option<String>>(2)?.map(PathBuf::from),
        created_at: r.get(3)?,
    })
}

/// Adds the folder at `path`, named after the folder. Adding the same path
/// twice fails (the column is UNIQUE).
pub fn add(db: &Db, path: &Path) -> Result<Project, StorageError> {
    let p = Project {
        id: Uuid::now_v7(),
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.display().to_string()),
        path: Some(path.to_path_buf()),
        created_at: now_ms(),
    };
    db.tx(|c| {
        c.execute(
            "INSERT INTO projects (id, name, path, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
            params![p.id.to_string(), p.name, path_text(path)?, p.created_at],
        )?;
        outbox::enqueue(c, p.id, RecordKind::Project, false)
    })?;
    Ok(p)
}

/// Every project, oldest first.
pub fn list(db: &Db) -> Result<Vec<Project>, StorageError> {
    db.with(|c| {
        let mut st =
            c.prepare("SELECT id, name, path, created_at FROM projects ORDER BY created_at, id")?;
        st.query_map([], row)?.collect()
    })
}

/// One project, if it exists.
pub fn get(db: &Db, id: Uuid) -> Result<Option<Project>, StorageError> {
    db.with(|c| {
        c.query_row(
            "SELECT id, name, path, created_at FROM projects WHERE id = ?1",
            [id.to_string()],
            row,
        )
        .optional()
    })
}

/// Sets this device's folder for a project. The path never syncs, so
/// nothing is queued.
pub fn set_path(db: &Db, id: Uuid, path: &Path) -> Result<(), StorageError> {
    db.with(|c| {
        c.execute(
            "UPDATE projects SET path = ?2 WHERE id = ?1",
            params![id.to_string(), path_text(path)?],
        )
    })?;
    Ok(())
}

/// Forgets a project and its sessions (the folder itself is untouched).
/// Queues a deletion marker for the project and every synced child (its
/// sessions, their messages, its commands and layout), as the sync spec asks.
pub fn remove(db: &Db, id: Uuid) -> Result<(), StorageError> {
    db.tx(|c| {
        // Collected before the DELETE: the cascade destroys the child rows,
        // and with them the only record of their ids.
        // Markers are queued before the DELETE too, since their stamp builds
        // on each row's stored version; a missing project queues nothing.
        let children = records::children(c, id, RecordKind::Project)?;
        outbox::enqueue(c, id, RecordKind::Project, true)?;
        for (child, kind) in children {
            outbox::enqueue(c, child, kind, true)?;
        }
        c.execute("DELETE FROM projects WHERE id = ?1", [id.to_string()])?;
        Ok(())
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_db;

    #[test]
    fn set_path_fills_a_synced_project() {
        let (_d, db) = test_db();
        let p = add(&db, Path::new("/code/a")).unwrap();
        db.with(|c| c.execute("UPDATE projects SET path = NULL", []))
            .unwrap();
        set_path(&db, p.id, Path::new("/code/b")).unwrap();
        assert_eq!(
            get(&db, p.id).unwrap().unwrap().path.unwrap(),
            Path::new("/code/b")
        );
    }

    #[test]
    fn project_add_rejects_duplicate_path() {
        let (_d, db) = test_db();
        let p = add(&db, Path::new("/code/nexum")).unwrap();
        assert_eq!(p.name, "nexum");
        assert!(add(&db, Path::new("/code/nexum")).is_err());
        assert_eq!(list(&db).unwrap(), vec![p.clone()]);
        assert_eq!(get(&db, p.id).unwrap(), Some(p.clone()));
        remove(&db, p.id).unwrap();
        assert!(list(&db).unwrap().is_empty());
    }
}
