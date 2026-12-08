//! Accounts: one row per signed-in CLI login Nexum knows about. A row holds
//! only Nexum's own data (name, color, config folder); the login itself
//! lives in the CLI's config folder and is never read by Nexum.

pub mod claude;
pub mod login;
pub mod shared;

use crate::adapters::{AccountRef, ClientKind};
use crate::storage::{
    Db, StorageError, enum_from, enum_text, next_stamp, now_ms, path_text, uuid_from,
};
use crate::sync::outbox::{self, RecordKind};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// An account as the UI sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: Uuid,
    pub client: ClientKind,
    pub name: String,
    pub color: String,
    /// `None` = the CLI's own default login (e.g. the existing `~/.claude`).
    pub config_dir: Option<PathBuf>,
    pub created_at: i64,
    /// A single glyph shown instead of the name's initial; None = the initial.
    pub icon: Option<String>,
}

impl Account {
    /// What an adapter needs to launch the CLI for this account.
    pub fn to_ref(&self) -> AccountRef {
        AccountRef {
            id: self.id,
            client: self.client,
            config_dir: self.config_dir.clone(),
        }
    }
}

/// Maps a row of `SELECT {COLUMNS}`.
fn row(r: &rusqlite::Row) -> rusqlite::Result<Account> {
    Ok(Account {
        id: uuid_from(&r.get::<_, String>(0)?)?,
        client: enum_from(&r.get::<_, String>(1)?)?,
        name: r.get(2)?,
        color: r.get(3)?,
        config_dir: r.get::<_, Option<String>>(4)?.map(PathBuf::from),
        created_at: r.get(5)?,
        icon: r.get(6)?,
    })
}

const COLUMNS: &str = "id, client, name, color, config_dir, created_at, icon";

/// The config folder a new account gets: `None` for the CLI's default login,
/// else a fresh empty folder. The folder name is its own id, unrelated to the
/// account's, so it can be made before the row exists.
pub fn new_config_dir(
    data_dir: &Path,
    use_default_login: bool,
) -> std::io::Result<Option<PathBuf>> {
    if use_default_login {
        return Ok(None);
    }
    claude::new_account_dir(data_dir, Uuid::now_v7()).map(Some)
}

/// Adds an account.
pub fn create(
    db: &Db,
    client: ClientKind,
    name: &str,
    color: &str,
    config_dir: Option<PathBuf>,
) -> Result<Account, StorageError> {
    let a = Account {
        id: Uuid::now_v7(),
        client,
        name: name.into(),
        color: color.into(),
        config_dir,
        created_at: now_ms(),
        icon: None,
    };
    db.tx(|c| {
        let dir = a.config_dir.as_deref().map(path_text).transpose()?;
        c.execute(
            &format!(
                "INSERT INTO accounts ({COLUMNS}, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?6)"
            ),
            params![
                a.id.to_string(),
                enum_text(&a.client),
                a.name,
                a.color,
                dir,
                a.created_at
            ],
        )?;
        outbox::enqueue(c, a.id, RecordKind::Account, false)
    })?;
    Ok(a)
}

/// Every account, oldest first.
pub fn list(db: &Db) -> Result<Vec<Account>, StorageError> {
    db.with(|c| {
        let mut st = c.prepare(&format!(
            "SELECT {COLUMNS} FROM accounts ORDER BY created_at, id"
        ))?;
        st.query_map([], row)?.collect()
    })
}

/// One account, if it exists.
pub fn get(db: &Db, id: Uuid) -> Result<Option<Account>, StorageError> {
    db.with(|c| {
        c.query_row(
            &format!("SELECT {COLUMNS} FROM accounts WHERE id = ?1"),
            [id.to_string()],
            row,
        )
        .optional()
    })
}

/// Renames, recolors or re-icons an account.
pub fn update(
    db: &Db,
    id: Uuid,
    name: &str,
    color: &str,
    icon: Option<&str>,
) -> Result<(), StorageError> {
    db.tx(|c| {
        let n = c.execute(
            "UPDATE accounts SET name = ?2, color = ?3, icon = ?5, updated_at = ?4 WHERE id = ?1",
            params![
                id.to_string(),
                name,
                color,
                next_stamp(c, "accounts", "id", &id.to_string())?,
                icon
            ],
        )?;
        // Nothing to sync if the account doesn't exist.
        if n > 0 {
            outbox::enqueue(c, id, RecordKind::Account, false)?;
        }
        Ok(())
    })?;
    Ok(())
}

/// Forgets an account. Its config folder (and the login inside) stays on
/// disk: deleting it is a separate, explicit user action. An account that
/// still has sessions is refused (`account.in_use`): their history needs it.
pub fn remove(db: &Db, id: Uuid) -> Result<(), StorageError> {
    let used: bool = db.with(|c| {
        c.query_row(
            "SELECT EXISTS (SELECT 1 FROM sessions WHERE account_id = ?1)",
            [id.to_string()],
            |r| r.get(0),
        )
    })?;
    if used {
        return Err(StorageError::InUse("account.in_use"));
    }
    db.tx(|c| {
        // Queued first: the marker's stamp builds on the row's stored version.
        outbox::enqueue(c, id, RecordKind::Account, true)?;
        c.execute("DELETE FROM accounts WHERE id = ?1", [id.to_string()])?;
        Ok(())
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_db;

    #[test]
    fn account_round_trip() {
        let (_d, db) = test_db();
        let default = create(&db, ClientKind::Claude, "Work", "#d97757", None).unwrap();
        let second = create(
            &db,
            ClientKind::Claude,
            "Personal",
            "#a78bfa",
            Some("/data/José Pérez/acc".into()),
        )
        .unwrap();
        assert_eq!(list(&db).unwrap(), vec![default.clone(), second.clone()]);
        assert_eq!(default.to_ref().config_dir, None);
        assert_eq!(
            second.to_ref().config_dir,
            Some(PathBuf::from("/data/José Pérez/acc"))
        );
        update(&db, second.id, "Home", "#fff", None).unwrap();
        assert_eq!(get(&db, second.id).unwrap().unwrap().name, "Home");
        remove(&db, default.id).unwrap();
        assert_eq!(list(&db).unwrap().len(), 1);
    }

    #[test]
    fn remove_refuses_account_with_sessions() {
        let (_d, db) = test_db();
        let s = crate::sessions::fixture::session(&db);
        let err = remove(&db, s.account_id).unwrap_err();
        assert_eq!(err.code(), "account.in_use");
        assert!(get(&db, s.account_id).unwrap().is_some());
    }
}
