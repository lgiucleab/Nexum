//! Queued prompts: a prompt the user wrote while an account was out of room,
//! sent into its chat once the chosen limit window resets. Items are synced
//! records, so every device shows them; the device that queued one sends it,
//! and another device may after a grace period (see `src/features/queue`).
//! Sent and cancelled items are deleted.

use crate::storage::{Db, StorageError, now_ms, uuid_from};
use crate::sync::outbox::{self, RecordKind};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// One queued prompt.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueItem {
    pub id: Uuid,
    pub session_id: Uuid,
    pub prompt: String,
    /// When it may be sent (Unix ms): the chosen window's reset time.
    pub run_after: i64,
    /// Which window it waits for: `five_hour` or `seven_day`.
    pub window: String,
    /// The device that queued it; `None` = this one.
    pub origin_device: Option<Uuid>,
    pub created_at: i64,
}

/// Maps a row of `SELECT id, session_id, prompt, run_after, window, origin_device, created_at`.
fn row(r: &rusqlite::Row) -> rusqlite::Result<QueueItem> {
    Ok(QueueItem {
        id: uuid_from(&r.get::<_, String>(0)?)?,
        session_id: uuid_from(&r.get::<_, String>(1)?)?,
        prompt: r.get(2)?,
        run_after: r.get(3)?,
        window: r.get(4)?,
        origin_device: r
            .get::<_, Option<String>>(5)?
            .map(|s| uuid_from(&s))
            .transpose()?,
        created_at: r.get(6)?,
    })
}

/// Queues `prompt` in `session_id` until `run_after`.
pub fn add(
    db: &Db,
    session_id: Uuid,
    prompt: &str,
    run_after: i64,
    window: &str,
) -> Result<QueueItem, StorageError> {
    let item = QueueItem {
        id: Uuid::now_v7(),
        session_id,
        prompt: prompt.to_string(),
        run_after,
        window: window.to_string(),
        origin_device: None,
        created_at: now_ms(),
    };
    db.tx(|c| {
        c.execute(
            "INSERT INTO queue_items (id, session_id, prompt, run_after, window, origin_device,
                 created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?6)",
            params![
                item.id.to_string(),
                session_id.to_string(),
                item.prompt,
                run_after,
                item.window,
                item.created_at
            ],
        )?;
        outbox::enqueue(c, item.id, RecordKind::QueueItem, false)
    })?;
    Ok(item)
}

/// Every queued prompt, soonest first.
pub fn list(db: &Db) -> Result<Vec<QueueItem>, StorageError> {
    db.with(|c| {
        let mut st = c.prepare(
            "SELECT id, session_id, prompt, run_after, window, origin_device, created_at
             FROM queue_items ORDER BY run_after, id",
        )?;
        st.query_map([], row)?.collect()
    })
}

/// Drops a queued prompt (sent or cancelled) here and, through sync, everywhere.
pub fn remove(db: &Db, id: Uuid) -> Result<(), StorageError> {
    db.tx(|c| {
        // Queued first: the marker's stamp builds on the row's stored version.
        outbox::enqueue(c, id, RecordKind::QueueItem, true)?;
        c.execute("DELETE FROM queue_items WHERE id = ?1", [id.to_string()])?;
        Ok(())
    })
}

/// Whether item `id` was queued on this device (false if it isn't here).
/// Without a server claim, only such items may be sent: another device's
/// item could also be sent there.
pub fn queued_here(db: &Db, id: Uuid) -> Result<bool, StorageError> {
    db.with(|c| {
        c.query_row(
            "SELECT count(*) > 0 FROM queue_items WHERE id = ?1 AND origin_device IS NULL",
            [id.to_string()],
            |r| r.get(0),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::fixture::session;
    use crate::storage::test_db;

    /// The outbox entries, as (id, deleted).
    fn outbox(db: &Db) -> Vec<(String, bool)> {
        db.with(|c| {
            let mut st = c.prepare("SELECT record_id, deleted FROM sync_outbox")?;
            st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
        })
        .unwrap()
    }

    #[test]
    fn add_list_remove_queue_for_sync() {
        let (_d, db) = test_db();
        db.with(|c| outbox::set_enabled(c, true)).unwrap();
        let s = session(&db);
        let late = add(&db, s.id, "b", 20, "seven_day").unwrap();
        let soon = add(&db, s.id, "a", 10, "five_hour").unwrap();
        let got: Vec<_> = list(&db).unwrap().into_iter().map(|q| q.id).collect();
        assert_eq!(got, [soon.id, late.id]);
        assert!(outbox(&db).contains(&(soon.id.to_string(), false)));
        remove(&db, soon.id).unwrap();
        assert_eq!(list(&db).unwrap().len(), 1);
        assert!(outbox(&db).contains(&(soon.id.to_string(), true)));
    }

    #[test]
    fn only_items_queued_here_are_ours_without_the_server() {
        let (_d, db) = test_db();
        let s = session(&db);
        let mine = add(&db, s.id, "a", 10, "five_hour").unwrap();
        let other = add(&db, s.id, "b", 10, "five_hour").unwrap();
        db.with(|c| {
            c.execute(
                "UPDATE queue_items SET origin_device = ?2 WHERE id = ?1",
                [other.id.to_string(), Uuid::now_v7().to_string()],
            )
        })
        .unwrap();
        assert!(queued_here(&db, mine.id).unwrap());
        assert!(!queued_here(&db, other.id).unwrap());
        assert!(!queued_here(&db, Uuid::now_v7()).unwrap());
    }
}
