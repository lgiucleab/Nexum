//! First-join merge. A device that already had data when it joined offers to
//! merge its projects and accounts with same-named synced ones (projects by
//! name, accounts by client and name, case ignored).
//!
//! The synced record keeps its id, so the other devices see no change. The
//! local record's children move under it, and its device-only fields
//! (`projects.path`, `accounts.config_dir`) are copied onto it. The local
//! duplicate is deleted with a deletion marker. Everything runs in one
//! transaction, before anything from this device is pushed, so a failure
//! leaves the local data as it was. Finishing the merge (with or without
//! picks) queues this device's data for upload.

use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::SyncError;
use super::outbox::{self, RecordKind};
use crate::storage::{Db, now_ms};

/// `sync_state` key holding the ids that were local when the device joined.
const LOCAL_KEY: &str = "merge_local";

/// What a merge pair joins.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeKind {
    Project,
    Account,
}

/// A local record and the synced record it probably duplicates.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergePair {
    pub kind: MergeKind,
    /// This device's record (removed by the merge).
    pub local: Uuid,
    /// The synced record (kept).
    pub remote: Uuid,
    /// The local record's name, for the list.
    pub name: String,
}

/// Remembers which projects and accounts exist on this device right now.
/// Called when the device joins, before anything is pulled.
pub fn mark_local(c: &Connection) -> rusqlite::Result<()> {
    let ids = |table: &str| -> rusqlite::Result<Vec<String>> {
        let mut st = c.prepare(&format!("SELECT id FROM {table}"))?;
        st.query_map([], |r| r.get(0))?.collect()
    };
    let mut all = ids("projects")?;
    all.extend(ids("accounts")?);
    c.execute(
        "INSERT OR REPLACE INTO sync_state (key, value) VALUES (?1, ?2)",
        params![LOCAL_KEY, all.join(",")],
    )?;
    Ok(())
}

/// The remembered local ids, if a merge is still to be offered.
fn local_ids(c: &Connection) -> rusqlite::Result<Option<HashSet<String>>> {
    let v: Option<String> = c
        .query_row(
            "SELECT value FROM sync_state WHERE key = ?1",
            [LOCAL_KEY],
            |r| r.get(0),
        )
        .optional()?;
    Ok(v.map(|v| {
        v.split(',')
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect()
    }))
}

/// Likely duplicates: each local project or account paired with the first
/// synced one of the same name (and client, for accounts), case ignored.
/// Empty once the merge is done or when the device had no data.
pub fn candidates(c: &Connection) -> rusqlite::Result<Vec<MergePair>> {
    let Some(local) = local_ids(c)? else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for (kind, sql) in [
        (
            MergeKind::Project,
            "SELECT id, name, '' FROM projects ORDER BY created_at, id",
        ),
        (
            MergeKind::Account,
            "SELECT id, name, client FROM accounts ORDER BY created_at, id",
        ),
    ] {
        let mut st = c.prepare(sql)?;
        let rows: Vec<(String, String, String)> = st
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let (mine, synced): (Vec<_>, Vec<_>) =
            rows.into_iter().partition(|(id, _, _)| local.contains(id));
        for (id, name, client) in &mine {
            let found = synced
                .iter()
                .find(|(_, n, cl)| n.to_lowercase() == name.to_lowercase() && cl == client);
            if let Some((rid, _, _)) = found {
                let parse = |s: &str| {
                    Uuid::parse_str(s).map_err(|e| {
                        rusqlite::Error::FromSqlConversionFailure(
                            0,
                            rusqlite::types::Type::Text,
                            e.into(),
                        )
                    })
                };
                out.push(MergePair {
                    kind,
                    local: parse(id)?,
                    remote: parse(rid)?,
                    name: name.clone(),
                });
            }
        }
    }
    Ok(out)
}

/// Merges every pair in `picks` and queues this device's data for upload,
/// in one transaction. Unpicked pairs stay separate. `picks` may be empty
/// (the user merges nothing, or there was nothing to merge).
pub fn merge(db: &Db, picks: &[MergePair]) -> Result<(), SyncError> {
    db.tx(|c| {
        for p in picks {
            match p.kind {
                MergeKind::Project => merge_project(c, p.local, p.remote)?,
                MergeKind::Account => merge_account(c, p.local, p.remote)?,
            }
        }
        enqueue_existing(c)?;
        c.execute("DELETE FROM sync_state WHERE key = ?1", [LOCAL_KEY])?;
        Ok(())
    })?;
    Ok(())
}

/// Fails with `QueryReturnedNoRows` unless `id` is in `table`.
fn must_exist(c: &Connection, table: &str, id: &str) -> rusqlite::Result<()> {
    c.query_row(
        &format!("SELECT 1 FROM {table} WHERE id = ?1"),
        [id],
        |_| Ok(()),
    )
}

/// Moves `local`'s sessions, commands, layout and local-only rows under
/// `remote`, gives `remote` the local folder, and deletes `local`.
fn merge_project(c: &Connection, local: Uuid, remote: Uuid) -> rusqlite::Result<()> {
    let (l, r) = (local.to_string(), remote.to_string());
    must_exist(c, "projects", &r)?;
    let path: Option<String> =
        c.query_row("SELECT path FROM projects WHERE id = ?1", [&l], |row| {
            row.get(0)
        })?;
    let now = now_ms();
    for table in ["sessions", "commands"] {
        c.execute(
            &format!("UPDATE {table} SET project_id = ?2, updated_at = ?3 WHERE project_id = ?1"),
            params![l, r, now],
        )?;
    }
    // One layout per project: the synced project's own layout wins.
    let remote_has_layout: bool = c.query_row(
        "SELECT count(*) > 0 FROM layouts WHERE project_id = ?1",
        [&r],
        |row| row.get(0),
    )?;
    if remote_has_layout {
        let ids: Vec<String> = c
            .prepare("SELECT id FROM layouts WHERE project_id = ?1")?
            .query_map([&l], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for id in ids {
            if let Ok(u) = Uuid::parse_str(&id) {
                outbox::enqueue(c, u, RecordKind::Layout, true)?;
            }
            c.execute("DELETE FROM layouts WHERE id = ?1", [&id])?;
        }
    } else {
        c.execute(
            "UPDATE layouts SET project_id = ?2, updated_at = ?3 WHERE project_id = ?1",
            params![l, r, now],
        )?;
    }
    c.execute(
        "UPDATE permission_rules SET project_id = ?2 WHERE project_id = ?1",
        params![l, r],
    )?;
    outbox::enqueue(c, local, RecordKind::Project, true)?;
    c.execute("DELETE FROM projects WHERE id = ?1", [&l])?;
    // After the delete: `path` is UNIQUE, and the local row held it.
    if path.is_some() {
        c.execute(
            "UPDATE projects SET path = ?2 WHERE id = ?1",
            params![r, path],
        )?;
    }
    Ok(())
}

/// Moves `local`'s sessions and local-only rows under `remote`, gives
/// `remote` the local login folder, and deletes `local`.
fn merge_account(c: &Connection, local: Uuid, remote: Uuid) -> rusqlite::Result<()> {
    let (l, r) = (local.to_string(), remote.to_string());
    must_exist(c, "accounts", &r)?;
    let dir: Option<String> = c.query_row(
        "SELECT config_dir FROM accounts WHERE id = ?1",
        [&l],
        |row| row.get(0),
    )?;
    c.execute(
        "UPDATE sessions SET account_id = ?2, updated_at = ?3 WHERE account_id = ?1",
        params![l, r, now_ms()],
    )?;
    c.execute(
        "UPDATE usage_snapshots SET account_id = ?2 WHERE account_id = ?1",
        params![l, r],
    )?;
    // A package installed on both stays once; the leftover goes with `local`.
    c.execute(
        "UPDATE OR IGNORE market_installs SET account_id = ?2 WHERE account_id = ?1",
        params![l, r],
    )?;
    c.execute(
        "UPDATE accounts SET config_dir = ?2, hidden = 0 WHERE id = ?1",
        params![r, dir],
    )?;
    outbox::enqueue(c, local, RecordKind::Account, true)?;
    c.execute("DELETE FROM accounts WHERE id = ?1", [&l])?;
    Ok(())
}

/// Queues every synced row on this device for upload.
// shortcut: also re-queues rows pulled from the server (their unchanged
// `updated_at` makes the push a no-op); limit to this device's rows if first
// uploads of large accounts get slow.
pub fn enqueue_existing(c: &Connection) -> rusqlite::Result<()> {
    for (table, kind) in [
        ("accounts", RecordKind::Account),
        ("projects", RecordKind::Project),
        ("sessions", RecordKind::Session),
        ("messages", RecordKind::Message),
        ("commands", RecordKind::Command),
        ("layouts", RecordKind::Layout),
        ("queue_items", RecordKind::QueueItem),
        ("sidebar_sections", RecordKind::Section),
        ("synced_plugins", RecordKind::Plugin),
        ("device_names", RecordKind::DeviceName),
    ] {
        let ids: Vec<String> = c
            .prepare(&format!("SELECT id FROM {table}"))?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for id in ids {
            if let Ok(u) = Uuid::parse_str(&id) {
                outbox::enqueue(c, u, kind, false)?;
            }
        }
    }
    Ok(())
}
