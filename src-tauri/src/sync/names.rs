//! Device names: what the user calls each of their computers ("MacBook Pro",
//! "Office PC"). A name is a synced record like any other, so it is sealed
//! with the sync key and the server only ever stores ciphertext. The record's
//! id is the device's own id, so every computer edits the same record.
use crate::storage::{Db, StorageError, now_ms};
use crate::sync::outbox::{self, RecordKind};
use rusqlite::params;
use std::collections::HashMap;
use uuid::Uuid;

/// The longest name kept, in characters.
pub const MAX_LEN: usize = 60;

/// Names device `id` (trimmed, cut to [`MAX_LEN`]); an empty name clears it.
/// Queues the change for the next push.
pub fn rename(db: &Db, id: Uuid, name: &str) -> Result<(), StorageError> {
    let name: String = name.trim().chars().take(MAX_LEN).collect();
    db.tx(|c| {
        if name.is_empty() {
            // The marker must be queued before the row goes (see `outbox::enqueue`).
            outbox::enqueue(c, id, RecordKind::DeviceName, true)?;
            c.execute("DELETE FROM device_names WHERE id = ?1", [id.to_string()])?;
        } else {
            c.execute(
                "INSERT INTO device_names (id, name, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT (id) DO UPDATE SET name = ?2, updated_at = ?3",
                params![id.to_string(), name, now_ms()],
            )?;
            outbox::enqueue(c, id, RecordKind::DeviceName, false)?;
        }
        Ok(())
    })
}

/// Every named device's name, by device id.
pub fn all(db: &Db) -> Result<HashMap<Uuid, String>, StorageError> {
    db.with(|c| {
        let mut st = c.prepare("SELECT id, name FROM device_names")?;
        let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = HashMap::new();
        for row in rows {
            let (id, name) = row?;
            if let Ok(id) = Uuid::parse_str(&id) {
                out.insert(id, name);
            }
        }
        Ok(out)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::records::{self, RemoteRecord};

    #[test]
    fn renames_trims_and_clears() {
        let (_d, db) = crate::storage::test_db();
        let id = Uuid::new_v4();
        rename(&db, id, "  MacBook Pro ").unwrap();
        assert_eq!(all(&db).unwrap()[&id], "MacBook Pro");
        rename(&db, id, &"x".repeat(100)).unwrap();
        assert_eq!(all(&db).unwrap()[&id].chars().count(), MAX_LEN);
        rename(&db, id, " ").unwrap();
        assert!(all(&db).unwrap().is_empty());
    }

    #[test]
    fn a_name_carries_to_another_computer() {
        let ((_d1, a), (_d2, b)) = (crate::storage::test_db(), crate::storage::test_db());
        let id = Uuid::new_v4();
        rename(&a, id, "Office PC").unwrap();
        let body = a
            .with(|c| Ok(records::encode(c, id, RecordKind::DeviceName, Uuid::nil())))
            .unwrap()
            .unwrap();
        let remote = RemoteRecord {
            id,
            epoch: 1,
            updated_at: body.updated_at,
            deleted: false,
            sealed: vec![],
        };
        b.with(|c| Ok(records::apply(c, std::path::Path::new("."), remote, body)))
            .unwrap()
            .unwrap();
        assert_eq!(all(&b).unwrap()[&id], "Office PC");
    }
}
