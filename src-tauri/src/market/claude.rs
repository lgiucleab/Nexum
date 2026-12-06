//! Claude Code's marketplace, through `claude plugin …` and `claude mcp …`
//! only (never the CLI's own files). Reads the JSON the CLI prints
//! (`plugin list --available --json`, `plugin marketplace list --json`, the
//! one-line result of every write with `--json`), the text of `plugin
//! details` and `mcp list`, and builds each action's arguments.
//!
//! Consent: when a marketplace declares a command for an install, the CLI
//! refuses and reports it with its own `sha256`; Nexum shows the command and
//! passes that hash back with `--accept-command` once the user confirms. The
//! CLI refuses again if anything changed since.

use super::runner::validate_id;
use super::{Action, Item, Kinds, MarketError, Marketplace, Popularity, ShownCommand, Verb};
use serde::Deserialize;
use std::ffi::OsString;

/// Reads `json` as `T`, as a protocol error naming `what` when it can't.
fn from_json<'a, T: Deserialize<'a>>(json: &'a str, what: &str) -> Result<T, MarketError> {
    serde_json::from_str(json.trim()).map_err(|e| MarketError::Cli(format!("{what}: {e}")))
}

/// One entry of `plugin list --available --json`'s `available` list.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Available {
    plugin_id: String,
    name: String,
    #[serde(default)]
    description: Option<String>,
    marketplace_name: String,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    install_count: Option<u64>,
    #[serde(default)]
    source: serde_json::Value,
}

/// Plugins the configured marketplaces offer. The CLI says nothing about
/// their hooks, skills or connectors until they are installed.
pub fn parse_available(json: &str) -> Result<Vec<Item>, MarketError> {
    /// The top-level object.
    #[derive(Deserialize)]
    struct Raw {
        #[serde(default)]
        available: Vec<Available>,
    }
    let raw: Raw = from_json(json, "plugin list")?;
    Ok(raw
        .available
        .into_iter()
        .map(|a| Item {
            id: a.plugin_id,
            name: a.name,
            description: a.description.unwrap_or_default(),
            kinds: Kinds {
                plugin: true,
                ..Kinds::default()
            },
            source: a.marketplace_name,
            version: a.version,
            popularity: a.install_count.map(Popularity::Installs),
            // Only a git or https source is a link worth showing.
            url: a.source["url"]
                .as_str()
                .or(a.source["repo"].as_str())
                .map(String::from),
            verbs: vec![Verb::Install],
            ..Item::default()
        })
        .collect())
}

/// One entry of `plugin list --json`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Installed {
    id: String,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    last_updated: Option<String>,
}

/// The account's installed plugins (install paths are never carried).
pub fn parse_installed(json: &str) -> Result<Vec<Item>, MarketError> {
    let raw: Vec<Installed> = from_json(json, "plugin list")?;
    Ok(raw
        .into_iter()
        .map(|p| {
            let (name, source) = p.id.split_once('@').unwrap_or((&p.id, ""));
            let toggle = if p.enabled {
                Verb::Disable
            } else {
                Verb::Enable
            };
            Item {
                name: name.into(),
                source: source.into(),
                id: p.id.clone(),
                kinds: Kinds {
                    plugin: true,
                    ..Kinds::default()
                },
                version: p.version,
                updated: p.last_updated,
                installed: true,
                enabled: Some(p.enabled),
                verbs: vec![toggle, Verb::Update, Verb::Setup, Verb::Uninstall],
                ..Item::default()
            }
        })
        .collect())
}

/// The configured marketplaces. The source shown is the repository, URL or
/// path the marketplace was added from; its folder on disk is not carried.
pub fn parse_marketplaces(json: &str) -> Result<Vec<Marketplace>, MarketError> {
    let raw: Vec<serde_json::Value> = from_json(json, "marketplace list")?;
    Ok(raw
        .into_iter()
        .filter_map(|m| {
            let name = m["name"].as_str()?.to_string();
            let source = ["repo", "url", "path"]
                .iter()
                .find_map(|k| m[*k].as_str())
                .or(m["source"].as_str())
                .unwrap_or_default()
                .to_string();
            Some(Marketplace {
                name,
                source,
                updated: m["lastUpdated"].as_str().map(String::from),
            })
        })
        .collect())
}

/// What an installed plugin brings, from `plugin details`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Inventory {
    pub hooks: bool,
    pub skill: bool,
    pub connector: bool,
}

/// Reads the component inventory of `plugin details` ("Skills (1)",
/// "Hooks (4)", "MCP servers (1)").
pub fn parse_details(text: &str) -> Inventory {
    // The count in "<label> (<n>)" at the start of a trimmed line.
    let count = |label: &str| {
        text.lines()
            .map(str::trim)
            .find_map(|l| l.strip_prefix(label)?.strip_prefix(" (")?.split(')').next())
            .and_then(|n| n.parse::<u32>().ok())
            .unwrap_or(0)
    };
    Inventory {
        hooks: count("Hooks") > 0,
        skill: count("Skills") > 0,
        connector: count("MCP servers") > 0,
    }
}

/// Whether `configure --json` lists any option (a schema with keys).
pub fn parse_configure(json: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(json.trim())
        .ok()
        .and_then(|v| v["schema"].as_object().map(|o| !o.is_empty()))
        .unwrap_or(false)
}

/// Reads the result line a write prints last with `--json`. A refused
/// declared command becomes `NeedsConfirmation`.
pub fn parse_run_output(stdout: &str) -> Result<(), MarketError> {
    /// The fields of the result line Nexum reads.
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Line {
        outcome: String,
        #[serde(default)]
        message: String,
        #[serde(default)]
        shown_command: Option<ShownCommand>,
    }
    let line = stdout
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| l.starts_with('{'))
        .ok_or_else(|| MarketError::Cli(stdout.trim().to_string()))?;
    let r: Line = from_json(line, "result")?;
    match (r.outcome.as_str(), r.shown_command) {
        ("ok", _) => Ok(()),
        (_, Some(c)) => Err(MarketError::NeedsConfirmation(c)),
        _ => Err(MarketError::Cli(r.message)),
    }
}

/// Reads `mcp list`: "name: target (HTTP) - status" or
/// "name: command args - status". Only the transport and the program or URL (without a query
/// string) are kept: arguments and query strings can hold keys, and env and
/// header values are never printed by `list` (`mcp get` would, so Nexum
/// never runs it).
pub fn parse_connectors(text: &str) -> Vec<Item> {
    text.lines()
        .filter_map(|line| {
            let (name, rest) = line.split_once(": ")?;
            if name.is_empty() || name.contains(' ') {
                return None; // "Checking MCP server health…" and the like
            }
            let target = rest.rsplit_once(" - ").map_or(rest, |(t, _)| t).trim();
            let (transport, place) = match target.rsplit_once(" (") {
                Some((url, t)) if t.ends_with(')') => (
                    t.trim_end_matches(')').to_string(),
                    url.split(['?', '#']).next().unwrap_or(url).to_string(),
                ),
                _ => (
                    "stdio".to_string(),
                    target.split_whitespace().next().unwrap_or("").to_string(),
                ),
            };
            Some(Item {
                id: name.into(),
                name: name.into(),
                description: format!("{transport} · {place}"),
                kinds: Kinds {
                    connector: true,
                    ..Kinds::default()
                },
                source: "mcp".into(),
                installed: true,
                // A plugin's own server goes away with its plugin.
                verbs: if name.starts_with("plugin:") {
                    vec![]
                } else {
                    vec![Verb::Remove]
                },
                ..Item::default()
            })
        })
        .collect()
}

/// The arguments for `action`. Every id goes through `validate_id` first.
pub fn action_args(action: &Action) -> Result<Vec<OsString>, MarketError> {
    // `plugin <verb> <id> --json`, plus `--accept-command <sha256>` if given.
    let plugin = |verb: &str, id: &str, accept: Option<&String>| {
        validate_id(id)?;
        let mut a = vec!["plugin", verb, id, "--json"];
        if let Some(sha) = accept {
            validate_id(sha)?;
            a.extend(["--accept-command", sha]);
        }
        Ok::<_, MarketError>(a.into_iter().map(OsString::from).collect())
    };
    // `plugin marketplace <verb> <name> [extra…] --json`.
    let market = |verb: &str, name: &str, extra: &[&str]| {
        validate_id(name)?;
        let mut a = vec!["plugin", "marketplace", verb, name];
        a.extend(extra);
        a.push("--json");
        Ok::<_, MarketError>(a.into_iter().map(OsString::from).collect())
    };
    match action {
        Action::Install { id, accept } => plugin("install", id, accept.as_ref()),
        Action::Update { id, accept } => plugin("update", id, accept.as_ref()),
        Action::Uninstall { id } => plugin("uninstall", id, None),
        Action::Enable { id } => plugin("enable", id, None),
        Action::Disable { id } => plugin("disable", id, None),
        Action::MarketplaceAdd { source } => market("add", source, &[]),
        Action::MarketplaceRemove { name } => market("remove", name, &["--scope", "user"]),
        Action::MarketplaceUpdate { name } => market("update", name, &[]),
        Action::ConnectorRemove { name } => {
            validate_id(name)?;
            Ok(["mcp", "remove", name]
                .into_iter()
                .map(OsString::from)
                .collect())
        }
    }
}

/// `plugin configure <id>`, typed into a terminal for the user to run: the
/// plugin's options and secrets go to the CLI, never through Nexum.
pub fn setup_args(id: &str) -> Vec<OsString> {
    ["plugin", "configure", id]
        .into_iter()
        .map(OsString::from)
        .collect()
}
