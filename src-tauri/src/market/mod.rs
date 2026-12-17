//! The plugin marketplace: one per provider (Claude Code, Codex, Gemini,
//! OpenCode). Everything is done through each CLI's own commands, plus two
//! public catalogs for Gemini and OpenCode. This file holds the types every
//! provider shares; `filter` searches them and `runner` calls the CLIs.

pub mod catalog;
pub mod claude;
#[cfg(test)]
mod claude_tests;
pub mod codex;
#[cfg(test)]
mod codex_tests;
pub mod filter;
pub mod gemini;
#[cfg(test)]
mod gemini_tests;
pub mod known;
pub mod opencode;
#[cfg(test)]
mod opencode_tests;
pub mod runner;
pub mod service;
pub mod skills;
pub mod synced;

use crate::adapters::AdapterError;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// The main navigation of a provider's marketplace.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Section {
    All,
    Plugins,
    Skills,
    Connectors,
}

/// What can be installed, or what the account already has.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum View {
    Discover,
    Installed,
}

/// Which sections an item shows up in.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kinds {
    pub plugin: bool,
    pub skill: bool,
    pub connector: bool,
}

/// How popular a catalog entry is: GitHub stars (Gemini), weekly npm
/// downloads (OpenCode) or installs (Claude Code marketplaces).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum Popularity {
    Stars(u64),
    WeeklyDownloads(u64),
    Installs(u64),
}

/// A button an item offers. The backend decides them, per provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verb {
    Install,
    Uninstall,
    Enable,
    Disable,
    Update,
    Setup,
    Remove,
    OpenFolder,
}

/// One row of a marketplace: a plugin, extension, npm package, skill or
/// connector. All text is untrusted display data (plain text only).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    /// What the CLI installs it by (`name@marketplace`, a repository URL,
    /// an npm package name, a connector name).
    pub id: String,
    pub name: String,
    pub description: String,
    pub kinds: Kinds,
    /// Where it comes from: a marketplace name, `geminicli.com`, `npm`…
    pub source: String,
    pub version: Option<String>,
    pub author: Option<String>,
    /// It brings hooks, which run commands on the user's computer.
    pub hooks: bool,
    /// It has options or secrets, set through the CLI's configure command.
    pub setup: bool,
    pub popularity: Option<Popularity>,
    pub updated: Option<String>,
    /// Homepage or repository, shown as text; never loaded by Nexum.
    pub url: Option<String>,
    pub installed: bool,
    /// Enabled or disabled, for installed items whose CLI reports it.
    pub enabled: Option<bool>,
    pub verbs: Vec<Verb>,
}

/// How an install gets the user's consent, per provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallFlow {
    /// Runs at once; a declared command the CLI refuses comes back as a
    /// `ShownCommand` to confirm (Claude Code).
    Direct,
    /// Runs in the built-in terminal, where the CLI asks its own questions.
    Terminal,
    /// Nexum warns that the package's code will run, then installs.
    Warn,
}

/// A marketplace source configured in a CLI (Claude Code, Codex).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Marketplace {
    pub name: String,
    pub source: String,
    pub updated: Option<String>,
}

/// A write the user asked for. It runs in one account, or once per account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Action {
    /// `accept` is the `sha256` the CLI reported with the declared command
    /// the user saw and confirmed (`ShownCommand`).
    Install {
        id: String,
        accept: Option<String>,
    },
    Uninstall {
        id: String,
    },
    Enable {
        id: String,
    },
    Disable {
        id: String,
    },
    Update {
        id: String,
        accept: Option<String>,
    },
    MarketplaceAdd {
        source: String,
    },
    MarketplaceRemove {
        name: String,
    },
    MarketplaceUpdate {
        name: String,
    },
    ConnectorRemove {
        name: String,
    },
}

/// A command a marketplace declares for an install, which the CLI refused to
/// run until a person confirms it. `sha256` is the CLI's own fingerprint of
/// it (command, mode and catalog revision), passed back to accept it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShownCommand {
    pub command: String,
    pub mode: Option<String>,
    pub sha256: String,
}

/// How one account's run of an action went.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    pub account_id: Uuid,
    pub ok: bool,
    /// The CLI's message when it failed (empty when it worked).
    pub message: String,
    /// Set when the CLI refused because a declared command needs consent.
    pub shown_command: Option<ShownCommand>,
}

/// Why a marketplace call failed.
#[derive(Debug, thiserror::Error)]
pub enum MarketError {
    #[error("not a valid name: {0}")]
    InvalidId(String),
    #[error("this CLI can't do that")]
    Unsupported,
    #[error("the plugin's command changed since you reviewed it")]
    CommandChanged,
    #[error("this install runs a command that needs your confirmation")]
    NeedsConfirmation(ShownCommand),
    #[error("these accounts belong to different CLIs")]
    MixedProviders,
    #[error("{0}")]
    Catalog(String),
    #[error("{0}")]
    Cli(String),
    #[error(transparent)]
    Adapter(#[from] AdapterError),
}

impl MarketError {
    /// The error code sent to the frontend (`errors.<code>` text).
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidId(_) => "market.invalid_id",
            Self::Unsupported => "market.unsupported",
            Self::CommandChanged => "market.command_changed",
            Self::NeedsConfirmation(_) => "market.needs_confirmation",
            Self::MixedProviders => "market.mixed_providers",
            Self::Catalog(_) => "market.catalog_failed",
            Self::Cli(_) => "market.cli_failed",
            Self::Adapter(AdapterError::CliNotFound(_)) => "cli.missing",
            Self::Adapter(_) => "cli.failed",
        }
    }
}

/// `scheme://host[:port]` of a connector URL. User info, path, query and
/// fragment are dropped: any of them can hold a key. Empty when `s` is not a URL.
pub fn url_origin(s: &str) -> String {
    let Some((scheme, rest)) = s.split_once("://") else {
        return String::new();
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    format!("{scheme}://{host}")
}

#[cfg(test)]
mod url_tests {
    use super::url_origin;

    #[test]
    fn connector_urls_keep_only_scheme_and_host() {
        assert_eq!(
            url_origin("https://user:token@mcp.example.com:8443/mcp/SECRETKEY/sse?key=1#x"),
            "https://mcp.example.com:8443"
        );
        assert_eq!(url_origin("http://host/path"), "http://host");
        assert_eq!(url_origin("not a url"), "");
    }
}
