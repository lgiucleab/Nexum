//! Plugin sync (a Pro feature): which plugins, skills and connectors are
//! installed on the user's computers, per CLI, so the Plugins screen can
//! offer the ones another computer has. Only names and ids are synced, never
//! a config file or a secret, and nothing is installed without the user's
//! click (installs can run code, so each one goes through the usual consent).
//! A row's id is derived from `(client, item_id)`, so two computers that
//! install the same plugin share one record instead of making two.

use crate::adapters::ClientKind;
use crate::storage::{Db, StorageError, enum_from, enum_text, now_ms};
use crate::sync::outbox::{self, RecordKind};
use aws_lc_rs::digest;
use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use uuid::Uuid;

/// `sync_state` key holding "1" while plugin sync is on.
const ON_KEY: &str = "plugins_sync";

/// One plugin installed on some computer of the user's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedPlugin {
    /// What the CLI installs it by (the market item id, or a Gemini URL).
    pub item_id: String,
    pub name: String,
}

/// The record id for `(client, item_id)`: the first 16 bytes of a SHA-256,
/// marked as a custom (version 8) UUID. The same on every computer.
pub fn record_id(client: ClientKind, item_id: &str) -> Uuid {
    let text = format!("nexum/v1/plugin\n{}\n{item_id}", enum_text(&client));
    let hash = digest::digest(&digest::SHA256, text.as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&hash.as_ref()[..16]);
    uuid::Builder::from_custom_bytes(bytes).into_uuid()
}

/// Whether plugin sync is on.
pub fn is_on(db: &Db) -> Result<bool, StorageError> {
    db.with(|c| {
        let v: Option<String> = c
            .query_row(
                "SELECT value FROM sync_state WHERE key = ?1",
                [ON_KEY],
                |r| r.get(0),
            )
            .optional()?;
        Ok(v.as_deref() == Some("1"))
    })
}

/// Turns plugin sync on or off. Turning it on queues the rows already here.
pub fn set_on(db: &Db, on: bool) -> Result<(), StorageError> {
    db.tx(|c| {
        c.execute(
            "INSERT INTO sync_state (key, value) VALUES (?1, ?2)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            params![ON_KEY, if on { "1" } else { "0" }],
        )?;
        if on {
            let ids: Vec<String> = c
                .prepare("SELECT id FROM synced_plugins")?
                .query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            for id in ids.iter().filter_map(|s| Uuid::parse_str(s).ok()) {
                outbox::enqueue(c, id, RecordKind::Plugin, false)?;
            }
        }
        Ok(())
    })
}

/// Records what is installed here for `client` (new rows only) and queues
/// them for upload. A no-op while plugin sync is off.
pub fn remember(
    db: &Db,
    client: ClientKind,
    installed: &[SyncedPlugin],
) -> Result<(), StorageError> {
    if installed.is_empty() || !is_on(db)? {
        return Ok(());
    }
    db.tx(|c| {
        for p in installed {
            let id = record_id(client, &p.item_id);
            let now = now_ms();
            let added = c.execute(
                "INSERT OR IGNORE INTO synced_plugins (id, client, item_id, name, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                params![id.to_string(), enum_text(&client), p.item_id, p.name, now],
            )?;
            if added > 0 {
                outbox::enqueue(c, id, RecordKind::Plugin, false)?;
            }
        }
        Ok(())
    })
}

/// Forgets `item_id` after the user removed it here, on every computer.
pub fn forget(db: &Db, client: ClientKind, item_id: &str) -> Result<(), StorageError> {
    let id = record_id(client, item_id);
    db.tx(|c| {
        // Queued before the DELETE: the marker's stamp builds on the row's version.
        if is_on_conn(c)? {
            outbox::enqueue(c, id, RecordKind::Plugin, true)?;
        }
        c.execute("DELETE FROM synced_plugins WHERE id = ?1", [id.to_string()])?;
        Ok(())
    })
}

/// `is_on` inside a transaction.
fn is_on_conn(c: &rusqlite::Connection) -> rusqlite::Result<bool> {
    let v: Option<String> = c
        .query_row(
            "SELECT value FROM sync_state WHERE key = ?1",
            [ON_KEY],
            |r| r.get(0),
        )
        .optional()?;
    Ok(v.as_deref() == Some("1"))
}

/// Every plugin recorded for `client`, by name; empty while plugin sync is off.
pub fn list(db: &Db, client: ClientKind) -> Result<Vec<SyncedPlugin>, StorageError> {
    if !is_on(db)? {
        return Ok(vec![]);
    }
    db.with(|c| {
        c.prepare("SELECT client, item_id, name FROM synced_plugins ORDER BY name COLLATE NOCASE")?
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    SyncedPlugin {
                        item_id: r.get(1)?,
                        name: r.get(2)?,
                    },
                ))
            })?
            .filter_map(|row| match row {
                Ok((k, p)) => match enum_from::<ClientKind>(&k) {
                    Ok(kind) if kind == client => Some(Ok(p)),
                    Ok(_) | Err(_) => None,
                },
                Err(e) => Some(Err(e)),
            })
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One plugin row.
    fn p(id: &str) -> SyncedPlugin {
        SyncedPlugin {
            item_id: id.into(),
            name: id.into(),
        }
    }

    #[test]
    fn same_plugin_same_id_on_every_computer() {
        let a = record_id(ClientKind::Claude, "ponytail@ponytail");
        assert_eq!(a, record_id(ClientKind::Claude, "ponytail@ponytail"));
        assert_ne!(a, record_id(ClientKind::Codex, "ponytail@ponytail"));
        assert_eq!(a.get_version_num(), 8);
    }

    #[test]
    fn off_records_nothing() {
        let (_d, db) = crate::storage::test_db();
        remember(&db, ClientKind::Claude, &[p("x")]).unwrap();
        set_on(&db, true).unwrap();
        assert!(list(&db, ClientKind::Claude).unwrap().is_empty());
    }

    #[test]
    fn remembers_lists_per_client_and_forgets() {
        let (_d, db) = crate::storage::test_db();
        set_on(&db, true).unwrap();
        remember(&db, ClientKind::Claude, &[p("b"), p("a")]).unwrap();
        remember(&db, ClientKind::Claude, &[p("a")]).unwrap();
        remember(&db, ClientKind::Codex, &[p("c")]).unwrap();
        assert_eq!(list(&db, ClientKind::Claude).unwrap(), vec![p("a"), p("b")]);
        forget(&db, ClientKind::Claude, "a").unwrap();
        assert_eq!(list(&db, ClientKind::Claude).unwrap(), vec![p("b")]);
        set_on(&db, false).unwrap();
        assert!(list(&db, ClientKind::Codex).unwrap().is_empty());
    }

    #[test]
    fn a_plugin_record_carries_to_another_computer() {
        use crate::sync::records::{self, RemoteRecord};
        let ((_d1, a), (_d2, b)) = (crate::storage::test_db(), crate::storage::test_db());
        set_on(&a, true).unwrap();
        set_on(&b, true).unwrap();
        remember(&a, ClientKind::Claude, &[p("ponytail@ponytail")]).unwrap();
        let id = record_id(ClientKind::Claude, "ponytail@ponytail");
        let body = a
            .with(|c| Ok(records::encode(c, id, RecordKind::Plugin, Uuid::nil())))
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
        assert_eq!(
            list(&b, ClientKind::Claude).unwrap(),
            vec![p("ponytail@ponytail")]
        );
    }
}
