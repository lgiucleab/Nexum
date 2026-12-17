//! Change capture for sync: the outbox of local records waiting to be pushed.
//! Store writes call `enqueue` in the same transaction as the change, so a
//! record is queued if and only if its change was committed.

use super::records;
use crate::storage::{enum_text, now_ms, stamp_after};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// What kind of record an outbox entry points at. Stored as snake_case text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordKind {
    Account,
    Project,
    Session,
    Message,
    Command,
    Layout,
    /// A prompt queued until a limit resets (`crate::queue`).
    QueueItem,
    /// A sidebar section (`crate::sessions::sections`).
    Section,
    /// A plugin installed on one of the user's computers (`crate::market::synced`).
    Plugin,
    /// A device's name (`sync::names`).
    DeviceName,
    /// The signed device trust list.
    TrustList,
    /// The per-epoch sync keys (see `sync::keys::EpochKeys`).
    EpochKeys,
    /// A kind from a newer Nexum, read from a remote body. Never queued.
    #[serde(other)]
    Unknown,
}

/// Queues record `id` for the next push; `deleted` queues a deletion marker.
/// One entry per record: a later change replaces the earlier entry, since the
/// push always sends the record's current state. A no-op while sync is off.
///
/// A deletion must be queued BEFORE the row is deleted: its `queued_at`
/// becomes the marker's `updated_at`, stamped after the row's stored version
/// (see `storage::stamp_after`), so the marker outranks a copy pulled from a
/// device whose clock runs ahead. A deletion for a row that doesn't exist is
/// not queued (there was nothing to delete).
pub fn enqueue(
    conn: &Connection,
    id: Uuid,
    kind: RecordKind,
    deleted: bool,
) -> rusqlite::Result<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    let queued_at = if deleted {
        match records::version(conn, id, kind)? {
            Some(v) => stamp_after(Some(v)),
            None => return Ok(()),
        }
    } else {
        now_ms()
    };
    conn.execute(
        "INSERT INTO sync_outbox (record_id, kind, deleted, queued_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (record_id) DO UPDATE SET
             kind = excluded.kind, deleted = excluded.deleted, queued_at = excluded.queued_at",
        params![id.to_string(), enum_text(&kind), deleted, queued_at],
    )?;
    Ok(())
}

/// Whether sync is on (`sync_state` key `enabled` is `1`).
pub fn is_enabled(conn: &Connection) -> rusqlite::Result<bool> {
    let v: Option<String> = conn
        .query_row(
            "SELECT value FROM sync_state WHERE key = 'enabled'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    Ok(v.as_deref() == Some("1"))
}

/// Turns change capture on or off.
pub fn set_enabled(conn: &Connection, on: bool) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO sync_state (key, value) VALUES ('enabled', ?1)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        [if on { "1" } else { "0" }],
    )?;
    Ok(())
}
