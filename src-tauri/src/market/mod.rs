//! The plugin marketplace: one per provider (Claude Code, Codex, Gemini,
//! OpenCode). Everything is done through each CLI's own commands, plus two
//! public catalogs for Gemini and OpenCode. This file holds the types every
//! provider shares; `filter` searches them and `runner` calls the CLIs.

pub mod catalog;
pub mod filter;
pub mod runner;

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

/// How popular a catalog entry is: GitHub stars (Gemini) or weekly npm
/// downloads (OpenCode).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum Popularity {
    Stars(u64),
    WeeklyDownloads(u64),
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
    /// `accept` is the declared command the user saw and confirmed.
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

/// How one account's run of an action went.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    pub account_id: Uuid,
    pub ok: bool,
    /// The CLI's message when it failed (empty when it worked).
    pub message: String,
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
            Self::MixedProviders => "market.mixed_providers",
            Self::Catalog(_) => "market.catalog_failed",
            Self::Cli(_) => "market.cli_failed",
            Self::Adapter(AdapterError::CliNotFound(_)) => "cli.missing",
            Self::Adapter(_) => "cli.failed",
        }
    }
}
