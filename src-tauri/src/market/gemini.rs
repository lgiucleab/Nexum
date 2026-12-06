//! Gemini CLI extensions, through `gemini extensions …` and `gemini mcp …`
//! only. Discover comes from the public gallery (`catalog.rs`); installs run
//! in the built-in terminal, where Gemini asks its own consent and settings
//! questions (secrets included) and Nexum never sees the answers.
//!
//! `extensions list -o json` prints its JSON on stderr; the runner returns
//! stderr when a successful run printed nothing on stdout.

use super::runner::validate_id;
use super::{Action, InstallFlow, Item, Kinds, MarketError, Verb};
use serde::Deserialize;
use std::ffi::OsString;

/// One extension of `extensions list -o json`: only the fields Nexum shows.
/// Paths, resolved setting values and skill bodies are never deserialized.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Extension {
    name: String,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    install_metadata: Option<InstallMetadata>,
    #[serde(default)]
    settings: Option<Vec<serde_json::Value>>,
    #[serde(default)]
    hooks: Option<serde_json::Value>,
    #[serde(default)]
    skills: Option<Vec<Skill>>,
    #[serde(default)]
    mcp_servers: Option<serde_json::Map<String, serde_json::Value>>,
}

/// Where an extension was installed from.
#[derive(Deserialize)]
struct InstallMetadata {
    #[serde(default)]
    source: Option<String>,
}

/// A skill an extension brings: its name and description only.
#[derive(Deserialize)]
struct Skill {
    name: String,
    #[serde(default)]
    description: Option<String>,
}

/// Reads `json` as the extension list.
fn extensions(json: &str) -> Result<Vec<Extension>, MarketError> {
    serde_json::from_str(json.trim()).map_err(|e| MarketError::Cli(format!("extensions list: {e}")))
}

/// The account's extensions. The id is the extension's name (what Gemini's
/// commands take); `url` holds the source it was installed from, so
/// Discover can match it with the gallery through `normalize_source`.
/// Gemini's JSON has no reliable user-scope enabled state, so both Enable
/// and Disable are offered.
pub fn parse_installed(json: &str) -> Result<Vec<Item>, MarketError> {
    Ok(extensions(json)?
        .into_iter()
        .map(|e| {
            let setup = e.settings.as_ref().is_some_and(|s| !s.is_empty());
            let hooks = match &e.hooks {
                Some(serde_json::Value::Object(o)) => !o.is_empty(),
                Some(serde_json::Value::Array(a)) => !a.is_empty(),
                _ => false,
            };
            let mut verbs = vec![Verb::Enable, Verb::Disable, Verb::Update];
            if setup {
                verbs.push(Verb::Setup);
            }
            verbs.push(Verb::Uninstall);
            Item {
                id: e.name.clone(),
                name: e.name,
                kinds: Kinds {
                    plugin: true,
                    skill: e.skills.as_ref().is_some_and(|s| !s.is_empty()),
                    connector: e.mcp_servers.as_ref().is_some_and(|m| !m.is_empty()),
                },
                source: "gemini".into(),
                version: e.version,
                hooks,
                setup,
                url: e.install_metadata.and_then(|m| m.source),
                installed: true,
                verbs,
                ..Item::default()
            }
        })
        .collect())
}

/// The skills the account's extensions bring, as read-only rows (they come
/// and go with their extension). Only a description's first line is kept.
pub fn parse_skills(json: &str) -> Result<Vec<Item>, MarketError> {
    Ok(extensions(json)?
        .into_iter()
        .flat_map(|e| {
            let ext = e.name;
            e.skills.unwrap_or_default().into_iter().map(move |s| Item {
                id: format!("{ext}/{}", s.name),
                name: s.name,
                description: s
                    .description
                    .unwrap_or_default()
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .to_string(),
                kinds: Kinds {
                    skill: true,
                    ..Kinds::default()
                },
                source: ext.clone(),
                installed: true,
                ..Item::default()
            })
        })
        .collect())
}

/// A source URL in a comparable form: lowercase host, no trailing `/` or
/// `.git`.
pub fn normalize_source(s: &str) -> String {
    let t = s.trim().trim_end_matches('/');
    let t = t.strip_suffix(".git").unwrap_or(t).trim_end_matches('/');
    match t.split_once("://") {
        Some((scheme, rest)) => {
            let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
            let path = if path.is_empty() {
                String::new()
            } else {
                format!("/{path}")
            };
            format!("{scheme}://{}{path}", host.to_lowercase())
        }
        None => t.to_string(),
    }
}

/// Reads `mcp list`: "✓ name: target (stdio) - Connected", or "✓ name (from
/// ext): …" for an extension's own server. Only the transport and the
/// program or URL (without a query string) are kept, as for Claude.
pub fn parse_connectors(text: &str) -> Vec<Item> {
    text.lines()
        .filter_map(|line| {
            // Drop the status mark ("✓ ", "✗ " or any other single glyph).
            let line = line.trim();
            let line = line
                .split_once(' ')
                .filter(|(mark, _)| mark.chars().count() == 1)?
                .1;
            let (head, rest) = line.split_once(": ")?;
            let (name, ext) = match head.split_once(" (from ") {
                Some((n, e)) => (n, Some(e.trim_end_matches(')'))),
                None => (head, None),
            };
            if name.is_empty() || name.contains(' ') {
                return None;
            }
            let target = rest.rsplit_once(" - ").map_or(rest, |(t, _)| t).trim();
            let (place, transport) = target
                .rsplit_once(" (")
                .map_or((target, "stdio"), |(p, t)| (p, t.trim_end_matches(')')));
            let place = if place.contains("://") {
                super::url_origin(place)
            } else {
                place.split_whitespace().next().unwrap_or("").to_string()
            };
            Some(Item {
                id: name.into(),
                name: name.into(),
                description: format!("{transport} · {place}"),
                kinds: Kinds {
                    connector: true,
                    ..Kinds::default()
                },
                source: ext.unwrap_or("mcp").into(),
                installed: true,
                verbs: if ext.is_some() {
                    vec![]
                } else {
                    vec![Verb::Remove]
                },
                ..Item::default()
            })
        })
        .collect()
}

/// `words… <name>` as OS strings, after checking `name`.
fn words(words: &[&str], name: &str, tail: &[&str]) -> Result<Vec<OsString>, MarketError> {
    validate_id(name)?;
    Ok(words
        .iter()
        .chain([&name])
        .chain(tail)
        .map(OsString::from)
        .collect())
}

/// The arguments for `action`. Installs go through `install_terminal_args`;
/// Gemini has no marketplaces.
pub fn action_args(action: &Action) -> Result<Vec<OsString>, MarketError> {
    match action {
        Action::Uninstall { id } => words(&["extensions", "uninstall"], id, &[]),
        Action::Enable { id } => words(&["extensions", "enable"], id, &[]),
        Action::Disable { id } => words(&["extensions", "disable"], id, &[]),
        Action::Update { id, .. } => words(&["extensions", "update"], id, &[]),
        // `mcp remove` defaults to the project scope; Nexum manages the user's.
        Action::ConnectorRemove { name } => words(&["mcp", "remove"], name, &["--scope", "user"]),
        Action::Install { .. }
        | Action::MarketplaceAdd { .. }
        | Action::MarketplaceRemove { .. }
        | Action::MarketplaceUpdate { .. } => Err(MarketError::Unsupported),
    }
}

/// `extensions install <url>`, run in the built-in terminal.
pub fn install_terminal_args(url: &str) -> Result<Vec<OsString>, MarketError> {
    super::runner::shell_safe(url)?;
    words(&["extensions", "install"], url, &[])
}

/// `extensions config <name>`, run in the built-in terminal (it asks for
/// each setting itself).
pub fn setup_args(name: &str) -> Vec<OsString> {
    ["extensions", "config", name]
        .into_iter()
        .map(OsString::from)
        .collect()
}

/// Gemini installs ask their own questions, so they run in the terminal.
pub fn install_flow() -> InstallFlow {
    InstallFlow::Terminal
}
