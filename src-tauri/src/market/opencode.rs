//! OpenCode plugins: npm packages installed with `opencode plugin <pkg>
//! --global` (global = the account's own config, under its isolated XDG
//! folders). OpenCode has no command to list or uninstall plugins, and its
//! config file can hold provider API keys, so Nexum never opens it: the
//! Installed list is what Nexum itself installed, recorded per account, and
//! uninstalling is done by the user in that file (Nexum only builds its path
//! to open it in the user's editor).

use super::runner::validate_id;
use super::{Action, InstallFlow, Item, Kinds, MarketError, Verb};
use crate::adapters::AccountRef;
use crate::storage::{Db, StorageError, now_ms};
use rusqlite::params;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// Records that `package` was installed into `account_id` (again is fine).
pub fn record_install(db: &Db, account_id: Uuid, package: &str) -> Result<(), StorageError> {
    db.with(|c| {
        c.execute(
            "INSERT OR REPLACE INTO market_installs (account_id, package, installed_at)
             VALUES (?1, ?2, ?3)",
            params![account_id.to_string(), package, now_ms()],
        )
    })?;
    Ok(())
}

/// Removes the record of `package` (after the user removed it from the file).
pub fn forget(db: &Db, account_id: Uuid, package: &str) -> Result<(), StorageError> {
    db.with(|c| {
        c.execute(
            "DELETE FROM market_installs WHERE account_id = ?1 AND package = ?2",
            params![account_id.to_string(), package],
        )
    })?;
    Ok(())
}

/// The packages recorded for `account_id`, oldest first.
pub fn recorded(db: &Db, account_id: Uuid) -> Result<Vec<String>, StorageError> {
    db.with(|c| {
        let mut st = c.prepare(
            "SELECT package FROM market_installs WHERE account_id = ?1
             ORDER BY installed_at, package",
        )?;
        st.query_map([account_id.to_string()], |r| r.get(0))?
            .collect()
    })
}

/// The recorded packages as Installed rows.
pub fn installed_items(db: &Db, account_id: Uuid) -> Result<Vec<Item>, StorageError> {
    Ok(recorded(db, account_id)?
        .into_iter()
        .map(|p| Item {
            id: p.clone(),
            name: p,
            kinds: Kinds {
                plugin: true,
                ..Kinds::default()
            },
            source: "npm".into(),
            installed: true,
            verbs: vec![Verb::Uninstall],
            ..Item::default()
        })
        .collect())
}

/// The account's OpenCode config file: under its isolated XDG config folder,
/// else `~/.config/opencode/opencode.json`. Only the path is built: Nexum
/// never opens, reads or stats it.
pub fn config_file(account: &AccountRef, home: &Path) -> PathBuf {
    let base = match &account.config_dir {
        Some(dir) => dir.join("config"),
        None => home.join(".config"),
    };
    base.join("opencode").join("opencode.json")
}

/// Reads `mcp list` (a box-drawn listing with colors): "●  ✗ name status"
/// starts a server, its last indented line is the command or URL. Only the
/// transport kind and the program or URL (without a query string) are kept.
pub fn parse_connectors(text: &str) -> Vec<Item> {
    let mut items: Vec<Item> = Vec::new();
    let mut target: Option<String> = None;
    // Finishes the current server with the last detail line seen.
    let finish = |items: &mut Vec<Item>, target: &mut Option<String>| {
        if let (Some(item), Some(t)) = (items.last_mut(), target.take()) {
            let (kind, place) = if t.contains("://") {
                (
                    "remote",
                    t.split(['?', '#']).next().unwrap_or("").to_string(),
                )
            } else {
                (
                    "local",
                    t.split_whitespace().next().unwrap_or("").to_string(),
                )
            };
            item.description = format!("{kind} · {place}");
        }
    };
    for raw in text.lines() {
        let line = strip_ansi(raw);
        let line = line.trim();
        if let Some(rest) = line.strip_prefix('●') {
            finish(&mut items, &mut target);
            let mut words = rest.split_whitespace().skip(1); // the status mark
            let (Some(name), status) = (words.next(), words.next()) else {
                continue;
            };
            items.push(Item {
                id: name.into(),
                name: name.into(),
                kinds: Kinds {
                    connector: true,
                    ..Kinds::default()
                },
                source: "mcp".into(),
                installed: true,
                enabled: Some(status != Some("disabled")),
                ..Item::default()
            });
        } else if let Some(detail) = line.strip_prefix('│') {
            let detail = detail.trim();
            if !detail.is_empty() && !items.is_empty() {
                target = Some(detail.to_string());
            }
        }
    }
    finish(&mut items, &mut target);
    items
}

/// `s` without ANSI color sequences (ESC `[` … letter).
fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            for d in chars.by_ref() {
                if d.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// The arguments for `action`: OpenCode can only install.
pub fn action_args(action: &Action) -> Result<Vec<OsString>, MarketError> {
    match action {
        Action::Install { id, .. } => {
            validate_id(id)?;
            Ok(["plugin", id.as_str(), "--global"]
                .into_iter()
                .map(OsString::from)
                .collect())
        }
        _ => Err(MarketError::Unsupported),
    }
}

/// An npm plugin runs its code on the user's computer and Nexum can't show
/// what it runs: Nexum warns, then installs.
pub fn install_flow() -> InstallFlow {
    InstallFlow::Warn
}
