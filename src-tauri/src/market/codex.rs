//! Codex's marketplace, through `codex plugin …` and `codex mcp …` only.
//! Codex prints JSON for lists and writes (`--json`); a failure is a
//! non-zero exit with the message on stderr, which the runner reports.
//! Codex has no enable, disable or update command for plugins, and its
//! installs ask nothing, so they run directly.

use super::runner::validate_id;
use super::{Action, InstallFlow, Item, Kinds, MarketError, Marketplace, Verb};
use serde::Deserialize;
use std::ffi::OsString;

/// Reads `json` as `T`, as a CLI error naming `what` when it can't.
fn from_json<'a, T: Deserialize<'a>>(json: &'a str, what: &str) -> Result<T, MarketError> {
    serde_json::from_str(json.trim()).map_err(|e| MarketError::Cli(format!("{what}: {e}")))
}

/// One plugin of `plugin list --json [--available]`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Plugin {
    plugin_id: String,
    name: String,
    marketplace_name: String,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    installed: bool,
    #[serde(default)]
    enabled: bool,
}

/// Reads `plugin list --json`: installed plugins first, then (with
/// `--available`) the ones the marketplaces offer. Codex gives no
/// description and no hooks, skills or connector flags.
pub fn parse_list(json: &str) -> Result<Vec<Item>, MarketError> {
    /// The top-level object.
    #[derive(Deserialize)]
    struct Raw {
        #[serde(default)]
        installed: Vec<Plugin>,
        #[serde(default)]
        available: Vec<Plugin>,
    }
    let raw: Raw = from_json(json, "plugin list")?;
    Ok(raw
        .installed
        .into_iter()
        .chain(raw.available)
        .map(|p| Item {
            id: p.plugin_id,
            name: p.name,
            kinds: Kinds {
                plugin: true,
                ..Kinds::default()
            },
            source: p.marketplace_name,
            version: p.version,
            installed: p.installed,
            enabled: p.installed.then_some(p.enabled),
            verbs: vec![if p.installed {
                Verb::Uninstall
            } else {
                Verb::Install
            }],
            ..Item::default()
        })
        .collect())
}

/// Reads `plugin marketplace list --json`; the source is the URL or path it
/// was added from (its folder on disk is not carried).
pub fn parse_marketplaces(json: &str) -> Result<Vec<Marketplace>, MarketError> {
    let raw: serde_json::Value = from_json(json, "marketplace list")?;
    Ok(raw["marketplaces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            Some(Marketplace {
                name: m["name"].as_str()?.to_string(),
                source: m["marketplaceSource"]["source"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string(),
                updated: None,
            })
        })
        .collect())
}

/// One server of `mcp list --json`: only the fields Nexum shows. `env`,
/// headers and token variable names are never deserialized.
#[derive(Deserialize)]
struct Server {
    name: String,
    #[serde(default)]
    enabled: Option<bool>,
    transport: Transport,
}

/// The transport part of a server.
#[derive(Deserialize)]
struct Transport {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    command: Option<String>,
    #[serde(default)]
    url: Option<String>,
}

/// Reads `mcp list --json`: the transport and the program or URL (without
/// a query string, which can hold keys); arguments are not shown either.
pub fn parse_connectors(json: &str) -> Result<Vec<Item>, MarketError> {
    let raw: Vec<Server> = from_json(json, "mcp list")?;
    Ok(raw
        .into_iter()
        .map(|s| {
            let place = s
                .transport
                .url
                .map(|u| u.split(['?', '#']).next().unwrap_or_default().to_string())
                .or(s.transport.command)
                .unwrap_or_default();
            Item {
                id: s.name.clone(),
                name: s.name,
                description: format!("{} · {place}", s.transport.kind),
                kinds: Kinds {
                    connector: true,
                    ..Kinds::default()
                },
                source: "mcp".into(),
                installed: true,
                enabled: s.enabled,
                verbs: vec![Verb::Remove],
                ..Item::default()
            }
        })
        .collect())
}

/// The arguments for `action`. Every id goes through `validate_id` first.
pub fn action_args(action: &Action) -> Result<Vec<OsString>, MarketError> {
    // `<words…> <id> [--json]` as OS strings, after checking `id`.
    let args = |words: &[&str], id: &str, json: bool| {
        validate_id(id)?;
        let mut a: Vec<&str> = words.to_vec();
        a.push(id);
        if json {
            a.push("--json");
        }
        Ok(a.into_iter().map(OsString::from).collect())
    };
    match action {
        Action::Install { id, .. } => args(&["plugin", "add"], id, true),
        Action::Uninstall { id } => args(&["plugin", "remove"], id, true),
        Action::MarketplaceAdd { source } => args(&["plugin", "marketplace", "add"], source, true),
        Action::MarketplaceRemove { name } => {
            args(&["plugin", "marketplace", "remove"], name, true)
        }
        Action::MarketplaceUpdate { name } => {
            args(&["plugin", "marketplace", "upgrade"], name, true)
        }
        Action::ConnectorRemove { name } => args(&["mcp", "remove"], name, false),
        Action::Enable { .. } | Action::Disable { .. } | Action::Update { .. } => {
            Err(MarketError::Unsupported)
        }
    }
}

/// Codex installs ask nothing (recorded with stdin closed), so they run
/// directly.
pub fn install_flow() -> InstallFlow {
    InstallFlow::Direct
}
