//! Record bodies and remote apply. `encode` turns one local row into the body
//! that gets sealed and pushed: only synced fields, never a config folder,
//! worktree, CLI conversation id or live status. `apply` writes a pulled,
//! already opened record into the local tables, last-writer-wins by
//! `updated_at`, with plain SQL so nothing is queued back to the server.
//! Records this version can't place yet (orphans) or can't read at all
//! (unknown kinds or fields) are parked in `sync_state`, never fatal.

use super::SyncError;
use super::outbox::RecordKind;
use crate::accounts;
use crate::adapters::ClientKind;
use crate::sessions::{SessionMode, SessionStatus};
use crate::storage::{enum_from, enum_text, uuid_from};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::path::Path;
use uuid::Uuid;

/// The body format version this code writes and reads.
pub const BODY_VERSION: u32 = 1;

/// The plaintext of one record, sealed with the epoch key under the AAD
/// `"nexum/v1/record" || id || epoch`. The kind lives here, inside the
/// ciphertext, so the server never learns what a record is. `deleted` and
/// `updated_at` are repeated here because the header copies are not
/// authenticated: the server could flip `deleted` or bump `updated_at` on a
/// replayed ciphertext. `apply` trusts only these and refuses a mismatch.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Body {
    pub v: u32,
    /// `Unknown` for a kind from a newer Nexum.
    pub kind: RecordKind,
    pub deleted: bool,
    pub updated_at: i64,
    /// The synced fields; their shape per kind is the `*Fields` structs
    /// below. `null` in a deletion marker.
    pub fields: serde_json::Value,
}

/// Domain prefix of a record's seal associated data.
const RECORD_DOMAIN: &[u8] = b"nexum/v1/record";

/// `"nexum/v1/record" || id (16) || epoch (4, big-endian)`: the associated
/// data a record is sealed under, so the server can't move a ciphertext to
/// another id or relabel its epoch.
pub fn record_aad(id: Uuid, epoch: u32) -> Vec<u8> {
    let mut m = RECORD_DOMAIN.to_vec();
    m.extend_from_slice(id.as_bytes());
    m.extend_from_slice(&epoch.to_be_bytes());
    m
}

/// A record as the server stores it: everything but `sealed` is visible to
/// (and changeable by) the server. Deletion markers are sealed too.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RemoteRecord {
    pub id: Uuid,
    pub epoch: u32,
    pub updated_at: i64,
    pub deleted: bool,
    pub sealed: Vec<u8>,
}

/// What `apply` did with one record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Applied {
    /// Inserted or overwritten.
    Written,
    /// Not newer than the local copy, or a message already here.
    Unchanged,
    /// A deletion marker removed the local row.
    Deleted,
    /// A deletion marker for an account local sessions still use: hidden.
    Hidden,
    /// Its parent isn't here yet: parked as `orphan:<id>`.
    Orphaned,
    /// Unknown kind or unreadable fields: parked as `unknown:<id>`.
    Unknown,
}

/// Account body. `default_login` = the encoding device uses the CLI's own
/// default login; the folder itself never leaves the device.
#[derive(Serialize, Deserialize)]
struct AccountFields {
    client: ClientKind,
    name: String,
    color: String,
    default_login: bool,
    created_at: i64,
    /// Missing in records from before icons.
    #[serde(default)]
    icon: Option<String>,
}

/// Project body: the name only, the folder is per device.
#[derive(Serialize, Deserialize)]
struct ProjectFields {
    name: String,
    created_at: i64,
}

/// Session body. No worktree, CLI conversation id or status.
#[derive(Serialize, Deserialize)]
struct SessionFields {
    project_id: Uuid,
    account_id: Uuid,
    client: ClientKind,
    title: String,
    model: Option<String>,
    mode: SessionMode,
    branch: Option<String>,
    effort: Option<String>,
    permission_mode: Option<String>,
    created_at: i64,
    /// The device the session was made on.
    origin_device: Uuid,
    /// Missing in records from before hand-offs.
    #[serde(default)]
    handed_to: Option<Uuid>,
    /// A side chat's main chat. Missing in records from before side chats.
    #[serde(default)]
    parent_session_id: Option<Uuid>,
    /// The chat-menu fields; missing in records from before the chat menu.
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    archived_at: Option<i64>,
    #[serde(default)]
    section_id: Option<Uuid>,
    #[serde(default)]
    nest_parent_id: Option<Uuid>,
}

/// Sidebar section body.
#[derive(Serialize, Deserialize)]
struct SectionFields {
    project_id: Uuid,
    name: String,
    position: i64,
    created_at: i64,
}

/// Synced plugin body (`crate::market::synced`).
#[derive(Serialize, Deserialize)]
struct PluginFields {
    client: ClientKind,
    item_id: String,
    name: String,
    created_at: i64,
}

/// Device name body (`sync::names`).
#[derive(Serialize, Deserialize)]
struct DeviceNameFields {
    name: String,
}

/// Message body: one stored event, append-only.
#[derive(Serialize, Deserialize)]
struct MessageFields {
    session_id: Uuid,
    seq: i64,
    role: String,
    kind: String,
    payload: serde_json::Value,
    created_at: i64,
}

/// Saved command body.
#[derive(Serialize, Deserialize)]
struct CommandFields {
    project_id: Uuid,
    command: String,
    created_at: i64,
}

/// Layout body; the panes are the frontend's JSON.
#[derive(Serialize, Deserialize)]
struct LayoutFields {
    project_id: Uuid,
    kind: String,
    panes: serde_json::Value,
}

/// Queued prompt body. `origin_device` is the device that queued it, which
/// sends it first.
#[derive(Serialize, Deserialize)]
struct QueueItemFields {
    session_id: Uuid,
    prompt: String,
    run_after: i64,
    window: String,
    created_at: i64,
    origin_device: Uuid,
}

/// A parked record, kept in `sync_state` as JSON.
#[derive(Serialize, Deserialize)]
struct Parked {
    remote: RemoteRecord,
    body: Body,
}

/// Reads one row with `sql` (bound to `id`) into a body's fields.
fn one<T: Serialize>(
    conn: &Connection,
    sql: &str,
    id: Uuid,
    f: impl FnOnce(&Row) -> rusqlite::Result<T>,
) -> Result<serde_json::Value, SyncError> {
    let v = conn
        .query_row(sql, [id.to_string()], f)
        .optional()?
        .ok_or(SyncError::Missing(id))?;
    Ok(serde_json::to_value(v).expect("record fields serialize"))
}

/// Reads a UUID column.
fn uuid_at(r: &Row, i: usize) -> rusqlite::Result<Uuid> {
    uuid_from(&r.get::<_, String>(i)?)
}

/// The body of local record `id`, from its synced fields only. A session made
/// here (`origin_device` NULL) carries `this_device` as its origin.
pub fn encode(
    conn: &Connection,
    id: Uuid,
    kind: RecordKind,
    this_device: Uuid,
) -> Result<Body, SyncError> {
    let fields = match kind {
        RecordKind::Account => one(
            conn,
            "SELECT client, name, color, config_dir IS NULL, created_at, icon FROM accounts WHERE id = ?1",
            id,
            |r| {
                Ok(AccountFields {
                    client: enum_from(&r.get::<_, String>(0)?)?,
                    name: r.get(1)?,
                    color: r.get(2)?,
                    default_login: r.get(3)?,
                    created_at: r.get(4)?,
                    icon: r.get(5)?,
                })
            },
        )?,
        RecordKind::Project => one(
            conn,
            "SELECT name, created_at FROM projects WHERE id = ?1",
            id,
            |r| {
                Ok(ProjectFields {
                    name: r.get(0)?,
                    created_at: r.get(1)?,
                })
            },
        )?,
        RecordKind::Session => one(
            conn,
            "SELECT project_id, account_id, client, title, model, mode, branch, effort,
                    permission_mode, created_at, origin_device, handed_to, parent_session_id,
                    pinned, archived_at, section_id, nest_parent_id
             FROM sessions WHERE id = ?1",
            id,
            |r| {
                Ok(SessionFields {
                    project_id: uuid_at(r, 0)?,
                    account_id: uuid_at(r, 1)?,
                    client: enum_from(&r.get::<_, String>(2)?)?,
                    title: r.get(3)?,
                    model: r.get(4)?,
                    mode: enum_from(&r.get::<_, String>(5)?)?,
                    branch: r.get(6)?,
                    effort: r.get(7)?,
                    permission_mode: r.get(8)?,
                    created_at: r.get(9)?,
                    origin_device: match r.get::<_, Option<String>>(10)? {
                        Some(s) => uuid_from(&s)?,
                        None => this_device,
                    },
                    handed_to: r
                        .get::<_, Option<String>>(11)?
                        .map(|t| uuid_from(&t))
                        .transpose()?,
                    parent_session_id: r
                        .get::<_, Option<String>>(12)?
                        .map(|t| uuid_from(&t))
                        .transpose()?,
                    pinned: r.get(13)?,
                    archived_at: r.get(14)?,
                    section_id: r
                        .get::<_, Option<String>>(15)?
                        .map(|t| uuid_from(&t))
                        .transpose()?,
                    nest_parent_id: r
                        .get::<_, Option<String>>(16)?
                        .map(|t| uuid_from(&t))
                        .transpose()?,
                })
            },
        )?,
        RecordKind::Section => one(
            conn,
            "SELECT project_id, name, position, created_at FROM sidebar_sections WHERE id = ?1",
            id,
            |r| {
                Ok(SectionFields {
                    project_id: uuid_at(r, 0)?,
                    name: r.get(1)?,
                    position: r.get(2)?,
                    created_at: r.get(3)?,
                })
            },
        )?,
        RecordKind::Plugin => one(
            conn,
            "SELECT client, item_id, name, created_at FROM synced_plugins WHERE id = ?1",
            id,
            |r| {
                Ok(PluginFields {
                    client: enum_from(&r.get::<_, String>(0)?)?,
                    item_id: r.get(1)?,
                    name: r.get(2)?,
                    created_at: r.get(3)?,
                })
            },
        )?,
        RecordKind::DeviceName => one(
            conn,
            "SELECT name FROM device_names WHERE id = ?1",
            id,
            |r| Ok(DeviceNameFields { name: r.get(0)? }),
        )?,
        RecordKind::Message => one(
            conn,
            "SELECT session_id, seq, role, kind, payload_json, created_at FROM messages WHERE id = ?1",
            id,
            |r| {
                let payload: String = r.get(4)?;
                let mut payload: serde_json::Value =
                    serde_json::from_str(&payload).map_err(|e| {
                        rusqlite::Error::FromSqlConversionFailure(
                            4,
                            rusqlite::types::Type::Text,
                            Box::new(e),
                        )
                    })?;
                // An attachment's copy lives on this device only: sync its name
                // and type, never its local path (or its bytes).
                // `get_mut`, not indexing: indexing would insert `"attachments": null`.
                if let Some(list) = payload
                    .get_mut("attachments")
                    .and_then(serde_json::Value::as_array_mut)
                {
                    for a in list {
                        if let Some(o) = a.as_object_mut() {
                            o.remove("path");
                        }
                    }
                }
                Ok(MessageFields {
                    session_id: uuid_at(r, 0)?,
                    seq: r.get(1)?,
                    role: r.get(2)?,
                    kind: r.get(3)?,
                    payload,
                    created_at: r.get(5)?,
                })
            },
        )?,
        RecordKind::Command => one(
            conn,
            "SELECT project_id, command, created_at FROM commands WHERE id = ?1",
            id,
            |r| {
                Ok(CommandFields {
                    project_id: uuid_at(r, 0)?,
                    command: r.get(1)?,
                    created_at: r.get(2)?,
                })
            },
        )?,
        RecordKind::Layout => one(
            conn,
            "SELECT project_id, kind, panes_json FROM layouts WHERE id = ?1",
            id,
            |r| {
                let panes: String = r.get(2)?;
                Ok(LayoutFields {
                    project_id: uuid_at(r, 0)?,
                    kind: r.get(1)?,
                    panes: serde_json::from_str(&panes).map_err(|e| {
                        rusqlite::Error::FromSqlConversionFailure(
                            2,
                            rusqlite::types::Type::Text,
                            Box::new(e),
                        )
                    })?,
                })
            },
        )?,
        RecordKind::QueueItem => one(
            conn,
            "SELECT session_id, prompt, run_after, window, created_at, origin_device
             FROM queue_items WHERE id = ?1",
            id,
            |r| {
                Ok(QueueItemFields {
                    session_id: uuid_at(r, 0)?,
                    prompt: r.get(1)?,
                    run_after: r.get(2)?,
                    window: r.get(3)?,
                    created_at: r.get(4)?,
                    origin_device: match r.get::<_, Option<String>>(5)? {
                        Some(s) => uuid_from(&s)?,
                        None => this_device,
                    },
                })
            },
        )?,
        RecordKind::TrustList | RecordKind::EpochKeys | RecordKind::Unknown => {
            return Err(SyncError::Invalid(format!("{kind:?} is not a row record")));
        }
    };
    let updated_at = version(conn, id, kind)?.ok_or(SyncError::Missing(id))?;
    Ok(Body {
        v: BODY_VERSION,
        kind,
        deleted: false,
        updated_at,
        fields,
    })
}

/// The stored version (`updated_at`) of local record `id`, or `None` if the
/// row is gone or `kind` has no row. Messages are append-only and have no
/// `updated_at`: their creation time is their only version.
pub fn version(conn: &Connection, id: Uuid, kind: RecordKind) -> rusqlite::Result<Option<i64>> {
    let (table, column) = match kind {
        RecordKind::Account => ("accounts", "updated_at"),
        RecordKind::Project => ("projects", "updated_at"),
        RecordKind::Session => ("sessions", "updated_at"),
        RecordKind::Message => ("messages", "created_at"),
        RecordKind::Command => ("commands", "updated_at"),
        RecordKind::Layout => ("layouts", "updated_at"),
        RecordKind::QueueItem => ("queue_items", "updated_at"),
        RecordKind::Section => ("sidebar_sections", "updated_at"),
        RecordKind::Plugin => ("synced_plugins", "updated_at"),
        RecordKind::DeviceName => ("device_names", "updated_at"),
        RecordKind::TrustList | RecordKind::EpochKeys | RecordKind::Unknown => return Ok(None),
    };
    conn.query_row(
        &format!("SELECT {column} FROM {table} WHERE id = ?1"),
        [id.to_string()],
        |r| r.get(0),
    )
    .optional()
}

/// The body of a deletion marker (the id is bound by the seal's AAD): no fields, only the
/// authenticated `deleted` flag and time.
pub fn encode_deleted(kind: RecordKind, updated_at: i64) -> Body {
    Body {
        v: BODY_VERSION,
        kind,
        deleted: true,
        updated_at,
        fields: serde_json::Value::Null,
    }
}

/// The synced children of record `id` whose deletion markers must go out
/// with its own: a project's sessions, their messages and queued prompts, its
/// commands and layout; a session's messages and queued prompts. Read before the delete, since the cascade
/// destroys the rows and with them the only record of their ids.
pub fn children(
    conn: &Connection,
    id: Uuid,
    kind: RecordKind,
) -> rusqlite::Result<Vec<(Uuid, RecordKind)>> {
    let sql = match kind {
        RecordKind::Project => {
            "SELECT id, 'session' FROM sessions WHERE project_id = ?1
             UNION ALL SELECT m.id, 'message' FROM messages m
                 JOIN sessions s ON s.id = m.session_id WHERE s.project_id = ?1
             UNION ALL SELECT id, 'command' FROM commands WHERE project_id = ?1
             UNION ALL SELECT id, 'layout' FROM layouts WHERE project_id = ?1
             UNION ALL SELECT q.id, 'queue_item' FROM queue_items q
                 JOIN sessions s ON s.id = q.session_id WHERE s.project_id = ?1
             UNION ALL SELECT id, 'section' FROM sidebar_sections WHERE project_id = ?1"
        }
        RecordKind::Session => {
            "SELECT id, 'message' FROM messages WHERE session_id = ?1
             UNION ALL SELECT id, 'queue_item' FROM queue_items WHERE session_id = ?1"
        }
        _ => return Ok(Vec::new()),
    };
    let mut st = conn.prepare(sql)?;
    st.query_map([id.to_string()], |r| {
        Ok((uuid_at(r, 0)?, enum_from(&r.get::<_, String>(1)?)?))
    })?
    .collect()
}

/// Applies one pulled record. `body` is its opened ciphertext; a header whose
/// `deleted` or `updated_at` disagrees with the body is refused unchanged,
/// and every decision uses the body's values. The caller runs a whole page in one transaction. Writes
/// go straight to SQL, never through the store functions, so nothing is
/// queued back. `data_dir` is where a new account's folder is made.
pub fn apply(
    conn: &Connection,
    data_dir: &Path,
    remote: RemoteRecord,
    body: Body,
) -> Result<Applied, SyncError> {
    let id = remote.id;
    if body.deleted != remote.deleted || body.updated_at != remote.updated_at {
        return Err(SyncError::Invalid(format!(
            "record {id}: header disagrees with its sealed body"
        )));
    }
    // Any earlier parked copy is superseded; it is parked again if needed.
    conn.execute(
        "DELETE FROM sync_state WHERE key IN (?1, ?2)",
        [format!("orphan:{id}"), format!("unknown:{id}")],
    )?;
    if body.deleted {
        return delete(conn, id);
    }
    let t = body.updated_at;
    let result = if body.v != BODY_VERSION {
        Ok(Applied::Unknown)
    } else {
        match body.kind {
            RecordKind::Account => fields(&body).map(|f| put_account(conn, data_dir, id, t, f)),
            RecordKind::Project => fields(&body).map(|f| put_project(conn, id, t, f)),
            RecordKind::Session => fields(&body).map(|f| put_session(conn, id, t, f)),
            RecordKind::Message => fields(&body).map(|f| put_message(conn, id, f)),
            RecordKind::Command => fields(&body).map(|f| put_command(conn, id, t, f)),
            RecordKind::Layout => fields(&body).map(|f| put_layout(conn, id, t, f)),
            RecordKind::QueueItem => fields(&body).map(|f| put_queue_item(conn, id, t, f)),
            RecordKind::Section => fields(&body).map(|f| put_section(conn, id, t, f)),
            RecordKind::Plugin => fields(&body).map(|f| put_plugin(conn, id, t, f)),
            RecordKind::DeviceName => fields(&body).map(|f| put_device_name(conn, id, t, f)),
            RecordKind::TrustList | RecordKind::EpochKeys => {
                return Err(SyncError::Invalid(format!(
                    "{:?} is applied by sync::keys",
                    body.kind
                )));
            }
            RecordKind::Unknown => Some(Ok(Applied::Unknown)),
        }
        // Fields this version can't read count as an unknown record.
        .unwrap_or(Ok(Applied::Unknown))
    }?;
    match result {
        Applied::Orphaned => park(conn, "orphan", remote, body)?,
        Applied::Unknown => park(conn, "unknown", remote, body)?,
        _ => {}
    }
    Ok(result)
}

/// Re-applies parked orphans whose parent has since arrived, until a pass
/// places nothing more (a parked session can unblock its parked messages).
/// Returns how many were placed.
pub fn retry_orphans(conn: &Connection, data_dir: &Path) -> Result<usize, SyncError> {
    let mut placed = 0;
    loop {
        let parked: Vec<String> = {
            let mut st = conn.prepare("SELECT value FROM sync_state WHERE key LIKE 'orphan:%'")?;
            st.query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?
        };
        let mut pass = 0;
        for value in parked {
            let p: Parked = serde_json::from_str(&value)
                .map_err(|e| SyncError::Invalid(format!("parked record: {e}")))?;
            if apply(conn, data_dir, p.remote, p.body)? != Applied::Orphaned {
                pass += 1;
            }
        }
        if pass == 0 {
            return Ok(placed);
        }
        placed += pass;
    }
}

/// Parks a record in `sync_state` as `<prefix>:<id>`.
fn park(
    conn: &Connection,
    prefix: &str,
    remote: RemoteRecord,
    body: Body,
) -> Result<(), SyncError> {
    let key = format!("{prefix}:{}", remote.id);
    let value = serde_json::to_string(&Parked { remote, body }).expect("parked record serializes");
    conn.execute(
        "INSERT INTO sync_state (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

/// A body's fields as `T`, or `None` if this version can't read them (e.g. a
/// client added by a newer Nexum). Extra fields are ignored.
fn fields<T: DeserializeOwned>(body: &Body) -> Option<T> {
    serde_json::from_value(body.fields.clone()).ok()
}

/// Whether a row with `id` exists in `table` (a literal from this module).
fn exists(conn: &Connection, table: &str, id: Uuid) -> rusqlite::Result<bool> {
    conn.query_row(
        &format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE id = ?1)"),
        [id.to_string()],
        |r| r.get(0),
    )
}

/// The local `updated_at` of row `id` in `table`, if the row exists.
fn local_stamp(conn: &Connection, table: &str, id: Uuid) -> rusqlite::Result<Option<i64>> {
    conn.query_row(
        &format!("SELECT updated_at FROM {table} WHERE id = ?1"),
        [id.to_string()],
        |r| r.get(0),
    )
    .optional()
}

/// A deletion marker: deletes whichever synced row has this id (ids are
/// UUIDs, unique across tables); the schema cascades to children. An account
/// local sessions still use is hidden instead, so their history keeps it.
fn delete(conn: &Connection, id: Uuid) -> Result<Applied, SyncError> {
    let used: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sessions WHERE account_id = ?1)",
        [id.to_string()],
        |r| r.get(0),
    )?;
    if used {
        conn.execute(
            "UPDATE accounts SET hidden = 1 WHERE id = ?1",
            [id.to_string()],
        )?;
        return Ok(Applied::Hidden);
    }
    for table in [
        "accounts",
        "projects",
        "sessions",
        "messages",
        "commands",
        "layouts",
        "queue_items",
        "sidebar_sections",
        "synced_plugins",
        "device_names",
    ] {
        if conn.execute(
            &format!("DELETE FROM {table} WHERE id = ?1"),
            [id.to_string()],
        )? > 0
        {
            return Ok(Applied::Deleted);
        }
    }
    Ok(Applied::Unchanged)
}

/// Inserts or updates an account. A new one gets its folder exactly as adding
/// an account does; an update never touches this device's folder or `hidden`.
fn put_account(
    conn: &Connection,
    data_dir: &Path,
    id: Uuid,
    t: i64,
    f: AccountFields,
) -> Result<Applied, SyncError> {
    match local_stamp(conn, "accounts", id)? {
        Some(local) if local >= t => Ok(Applied::Unchanged),
        Some(_) => {
            conn.execute(
                "UPDATE accounts SET client = ?2, name = ?3, color = ?4, updated_at = ?5, icon = ?6 WHERE id = ?1",
                params![id.to_string(), enum_text(&f.client), f.name, f.color, t, f.icon],
            )?;
            Ok(Applied::Written)
        }
        None => {
            // shortcut: if the page's transaction rolls back, the new empty
            // folder stays behind; harmless, and reused by no one.
            let dir = accounts::new_config_dir(data_dir, f.default_login)?;
            let dir = dir.as_deref().map(crate::storage::path_text).transpose()?;
            conn.execute(
                "INSERT INTO accounts (id, client, name, color, config_dir, created_at, updated_at, icon)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    id.to_string(),
                    enum_text(&f.client),
                    f.name,
                    f.color,
                    dir,
                    f.created_at,
                    t,
                    f.icon
                ],
            )?;
            Ok(Applied::Written)
        }
    }
}

/// Inserts or renames a project. A new one has no folder on this device.
fn put_project(
    conn: &Connection,
    id: Uuid,
    t: i64,
    f: ProjectFields,
) -> Result<Applied, SyncError> {
    match local_stamp(conn, "projects", id)? {
        Some(local) if local >= t => return Ok(Applied::Unchanged),
        Some(_) => conn.execute(
            "UPDATE projects SET name = ?2, updated_at = ?3 WHERE id = ?1",
            params![id.to_string(), f.name, t],
        )?,
        None => conn.execute(
            "INSERT INTO projects (id, name, path, created_at, updated_at) VALUES (?1, ?2, NULL, ?3, ?4)",
            params![id.to_string(), f.name, f.created_at, t],
        )?,
    };
    Ok(Applied::Written)
}

/// Inserts or updates a session. A new one arrives stopped (no process
/// here), with no worktree or CLI conversation id. Updates leave those
/// local fields and the origin alone.
fn put_session(
    conn: &Connection,
    id: Uuid,
    t: i64,
    f: SessionFields,
) -> Result<Applied, SyncError> {
    if !exists(conn, "projects", f.project_id)? || !exists(conn, "accounts", f.account_id)? {
        return Ok(Applied::Orphaned);
    }
    match local_stamp(conn, "sessions", id)? {
        Some(local) if local >= t => return Ok(Applied::Unchanged),
        Some(_) => conn.execute(
            "UPDATE sessions SET project_id = ?2, account_id = ?3, client = ?4, title = ?5,
                 model = ?6, mode = ?7, branch = ?8, effort = ?9, permission_mode = ?10,
                 updated_at = ?11, handed_to = ?12, parent_session_id = ?13, pinned = ?14,
                 archived_at = ?15, section_id = ?16, nest_parent_id = ?17 WHERE id = ?1",
            params![
                id.to_string(),
                f.project_id.to_string(),
                f.account_id.to_string(),
                enum_text(&f.client),
                f.title,
                f.model,
                enum_text(&f.mode),
                f.branch,
                f.effort,
                f.permission_mode,
                t,
                f.handed_to.map(|u| u.to_string()),
                f.parent_session_id.map(|u| u.to_string()),
                f.pinned,
                f.archived_at,
                f.section_id.map(|u| u.to_string()),
                f.nest_parent_id.map(|u| u.to_string())
            ],
        )?,
        None => conn.execute(
            "INSERT INTO sessions (id, project_id, account_id, client, title, model, mode,
                 worktree_path, branch, cli_session_id, status, created_at, effort,
                 permission_mode, updated_at, origin_device, handed_to, parent_session_id,
                 pinned, archived_at, section_id, nest_parent_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, NULL, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                 ?17, ?18, ?19, ?20)",
            params![
                id.to_string(),
                f.project_id.to_string(),
                f.account_id.to_string(),
                enum_text(&f.client),
                f.title,
                f.model,
                enum_text(&f.mode),
                f.branch,
                enum_text(&SessionStatus::Stopped),
                f.created_at,
                f.effort,
                f.permission_mode,
                t,
                f.origin_device.to_string(),
                f.handed_to.map(|u| u.to_string()),
                f.parent_session_id.map(|u| u.to_string()),
                f.pinned,
                f.archived_at,
                f.section_id.map(|u| u.to_string()),
                f.nest_parent_id.map(|u| u.to_string())
            ],
        )?,
    };
    Ok(Applied::Written)
}

/// Inserts a message unless a copy (same id or same `(session_id, seq)`) is
/// already here. Messages are append-only, so there is nothing to update.
fn put_message(conn: &Connection, id: Uuid, f: MessageFields) -> Result<Applied, SyncError> {
    if !exists(conn, "sessions", f.session_id)? {
        return Ok(Applied::Orphaned);
    }
    let n = conn.execute(
        "INSERT INTO messages (id, session_id, seq, role, kind, payload_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT DO NOTHING",
        params![
            id.to_string(),
            f.session_id.to_string(),
            f.seq,
            f.role,
            f.kind,
            f.payload.to_string(),
            f.created_at
        ],
    )?;
    Ok(if n > 0 {
        Applied::Written
    } else {
        Applied::Unchanged
    })
}

/// Inserts or updates a saved command.
fn put_command(
    conn: &Connection,
    id: Uuid,
    t: i64,
    f: CommandFields,
) -> Result<Applied, SyncError> {
    if !exists(conn, "projects", f.project_id)? {
        return Ok(Applied::Orphaned);
    }
    match local_stamp(conn, "commands", id)? {
        Some(local) if local >= t => return Ok(Applied::Unchanged),
        Some(_) => conn.execute(
            "UPDATE commands SET project_id = ?2, command = ?3, updated_at = ?4 WHERE id = ?1",
            params![id.to_string(), f.project_id.to_string(), f.command, t],
        )?,
        None => conn.execute(
            "INSERT INTO commands (id, project_id, command, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                id.to_string(),
                f.project_id.to_string(),
                f.command,
                f.created_at,
                t
            ],
        )?,
    };
    Ok(Applied::Written)
}

/// Writes a project's layout. One layout per project: two devices may each
/// have made one under different ids, so the newest wins whatever its id,
/// and every device converges on the same row.
fn put_layout(conn: &Connection, id: Uuid, t: i64, f: LayoutFields) -> Result<Applied, SyncError> {
    if !exists(conn, "projects", f.project_id)? {
        return Ok(Applied::Orphaned);
    }
    let (id, project) = (id.to_string(), f.project_id.to_string());
    let local: Option<i64> = conn.query_row(
        "SELECT max(updated_at) FROM layouts WHERE id = ?1 OR project_id = ?2",
        [&id, &project],
        |r| r.get(0),
    )?;
    if local.is_some_and(|l| l >= t) {
        return Ok(Applied::Unchanged);
    }
    conn.execute(
        "DELETE FROM layouts WHERE id = ?1 OR project_id = ?2",
        [&id, &project],
    )?;
    conn.execute(
        "INSERT INTO layouts (id, project_id, kind, panes_json, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, project, f.kind, f.panes.to_string(), t],
    )?;
    Ok(Applied::Written)
}

/// Inserts or updates a sidebar section; parked until its project is here.
/// Writes a pulled plugin row, last writer wins.
fn put_plugin(conn: &Connection, id: Uuid, t: i64, f: PluginFields) -> Result<Applied, SyncError> {
    match local_stamp(conn, "synced_plugins", id)? {
        Some(local) if local >= t => return Ok(Applied::Unchanged),
        Some(_) => conn.execute(
            "UPDATE synced_plugins SET name = ?2, updated_at = ?3 WHERE id = ?1",
            params![id.to_string(), f.name, t],
        )?,
        None => conn.execute(
            "INSERT INTO synced_plugins (id, client, item_id, name, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id.to_string(),
                enum_text(&f.client),
                f.item_id,
                f.name,
                f.created_at,
                t
            ],
        )?,
    };
    Ok(Applied::Written)
}

fn put_device_name(
    conn: &Connection,
    id: Uuid,
    t: i64,
    f: DeviceNameFields,
) -> Result<Applied, SyncError> {
    match local_stamp(conn, "device_names", id)? {
        Some(local) if local >= t => return Ok(Applied::Unchanged),
        _ => conn.execute(
            "INSERT INTO device_names (id, name, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT (id) DO UPDATE SET name = ?2, updated_at = ?3",
            params![id.to_string(), f.name, t],
        )?,
    };
    Ok(Applied::Written)
}

fn put_section(
    conn: &Connection,
    id: Uuid,
    t: i64,
    f: SectionFields,
) -> Result<Applied, SyncError> {
    if !exists(conn, "projects", f.project_id)? {
        return Ok(Applied::Orphaned);
    }
    match local_stamp(conn, "sidebar_sections", id)? {
        Some(local) if local >= t => return Ok(Applied::Unchanged),
        Some(_) => conn.execute(
            "UPDATE sidebar_sections SET name = ?2, position = ?3, updated_at = ?4 WHERE id = ?1",
            params![id.to_string(), f.name, f.position, t],
        )?,
        None => conn.execute(
            "INSERT INTO sidebar_sections (id, project_id, name, position, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id.to_string(),
                f.project_id.to_string(),
                f.name,
                f.position,
                f.created_at,
                t
            ],
        )?,
    };
    Ok(Applied::Written)
}

/// Inserts or updates a queued prompt; parked until its session is here.
fn put_queue_item(
    conn: &Connection,
    id: Uuid,
    t: i64,
    f: QueueItemFields,
) -> Result<Applied, SyncError> {
    if !exists(conn, "sessions", f.session_id)? {
        return Ok(Applied::Orphaned);
    }
    match local_stamp(conn, "queue_items", id)? {
        Some(local) if local >= t => return Ok(Applied::Unchanged),
        Some(_) => conn.execute(
            "UPDATE queue_items SET prompt = ?2, run_after = ?3, window = ?4, updated_at = ?5
             WHERE id = ?1",
            params![id.to_string(), f.prompt, f.run_after, f.window, t],
        )?,
        None => conn.execute(
            "INSERT INTO queue_items (id, session_id, prompt, run_after, window, origin_device,
                 created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                id.to_string(),
                f.session_id.to_string(),
                f.prompt,
                f.run_after,
                f.window,
                f.origin_device.to_string(),
                f.created_at,
                t
            ],
        )?,
    };
    Ok(Applied::Written)
}
