//! Sidebar sections: named groups of chats inside a project. Synced like
//! sessions (`updated_at` plus deletion markers). A chat points at its
//! section through `sessions.section_id`.

use crate::storage::{Db, StorageError, next_stamp, now_ms, uuid_from};
use crate::sync::outbox::{self, RecordKind};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// A section as the UI sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub id: Uuid,
    pub project_id: Uuid,
    pub name: String,
    /// Order inside the project, lowest first.
    pub position: i64,
    pub created_at: i64,
}

/// A project's sections, in order.
pub fn list(db: &Db, project_id: Uuid) -> Result<Vec<Section>, StorageError> {
    db.with(|c| {
        let mut st = c.prepare(
            "SELECT id, project_id, name, position, created_at FROM sidebar_sections
             WHERE project_id = ?1 ORDER BY position, created_at, id",
        )?;
        st.query_map([project_id.to_string()], |r| {
            Ok(Section {
                id: uuid_from(&r.get::<_, String>(0)?)?,
                project_id: uuid_from(&r.get::<_, String>(1)?)?,
                name: r.get(2)?,
                position: r.get(3)?,
                created_at: r.get(4)?,
            })
        })?
        .collect()
    })
}

/// Adds a section at the end of the project's list.
pub fn create(db: &Db, project_id: Uuid, name: &str) -> Result<Section, StorageError> {
    let id = Uuid::now_v7();
    let now = now_ms();
    let position = db.tx(|c| {
        let position: i64 = c.query_row(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM sidebar_sections WHERE project_id = ?1",
            [project_id.to_string()],
            |r| r.get(0),
        )?;
        c.execute(
            "INSERT INTO sidebar_sections (id, project_id, name, position, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![id.to_string(), project_id.to_string(), name, position, now],
        )?;
        outbox::enqueue(c, id, RecordKind::Section, false)?;
        Ok(position)
    })?;
    Ok(Section {
        id,
        project_id,
        name: name.to_string(),
        position,
        created_at: now,
    })
}

/// Renames a section.
pub fn rename(db: &Db, id: Uuid, name: &str) -> Result<(), StorageError> {
    db.tx(|c| {
        let key = id.to_string();
        let n = c.execute(
            "UPDATE sidebar_sections SET name = ?2, updated_at = ?3 WHERE id = ?1",
            params![key, name, next_stamp(c, "sidebar_sections", "id", &key)?],
        )?;
        if n > 0 {
            outbox::enqueue(c, id, RecordKind::Section, false)?;
        }
        Ok(())
    })
}

/// Deletes a section; its chats go back to the project (`section_id` NULL,
/// synced so other devices move them too).
pub fn delete(db: &Db, id: Uuid) -> Result<(), StorageError> {
    db.tx(|c| {
        let key = id.to_string();
        let members: Vec<String> = c
            .prepare("SELECT id FROM sessions WHERE section_id = ?1")?
            .query_map([&key], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for s in members {
            let stamp = next_stamp(c, "sessions", "id", &s)?;
            c.execute(
                "UPDATE sessions SET section_id = NULL, updated_at = ?2 WHERE id = ?1",
                params![s, stamp],
            )?;
            outbox::enqueue(c, uuid_from(&s)?, RecordKind::Session, false)?;
        }
        // Queued before the DELETE: the marker's stamp builds on the row's version.
        outbox::enqueue(c, id, RecordKind::Section, true)?;
        c.execute("DELETE FROM sidebar_sections WHERE id = ?1", [key])?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::{self, SessionPatch, fixture};
    use crate::storage::test_db;

    #[test]
    fn sections_round_trip_and_delete_frees_their_chats() {
        let (_d, db) = test_db();
        let s = fixture::session(&db);
        let a = create(&db, s.project_id, "Bugs").unwrap();
        let b = create(&db, s.project_id, "Ideas").unwrap();
        assert_eq!((a.position, b.position), (0, 1));
        rename(&db, a.id, "Fixes").unwrap();
        let names: Vec<_> = list(&db, s.project_id)
            .unwrap()
            .into_iter()
            .map(|x| x.name)
            .collect();
        assert_eq!(names, ["Fixes", "Ideas"]);
        sessions::update(
            &db,
            s.id,
            SessionPatch {
                section_id: Some(Some(a.id)),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            sessions::get(&db, s.id).unwrap().unwrap().section_id,
            Some(a.id)
        );
        delete(&db, a.id).unwrap();
        assert_eq!(sessions::get(&db, s.id).unwrap().unwrap().section_id, None);
        assert_eq!(list(&db, s.project_id).unwrap(), vec![b]);
    }
}
