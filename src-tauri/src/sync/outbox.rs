//! Change capture for sync: the outbox of local records waiting to be pushed.
//! Store writes call `enqueue` in the same transaction as the change, so a
//! record is queued if and only if its change was committed.

use crate::storage::{enum_text, now_ms};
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
pub fn enqueue(
    conn: &Connection,
    id: Uuid,
    kind: RecordKind,
    deleted: bool,
) -> rusqlite::Result<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    conn.execute(
        "INSERT INTO sync_outbox (record_id, kind, deleted, queued_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (record_id) DO UPDATE SET
             kind = excluded.kind, deleted = excluded.deleted, queued_at = excluded.queued_at",
        params![id.to_string(), enum_text(&kind), deleted, now_ms()],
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
