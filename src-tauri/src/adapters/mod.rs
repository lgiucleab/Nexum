//! The adapter layer: one `AgentAdapter` per CLI (Claude Code, Codex, Gemini,
//! OpenCode) behind a common interface, so sessions, UI and storage never
//! care which CLI is running.
//!
//! The spec's single trait is split in two: `AgentAdapter` knows how to start
//! a CLI, `AgentSession` controls one running process. One adapter spawns many
//! sessions (one per account × project).

pub mod acp;
pub mod claude;
pub mod discovery;
pub mod install;
pub mod opencode;
pub mod pty;

use crate::events::{AgentEvent, PermissionDecision, UsageInfo};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// Which official CLI a session uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClientKind {
    Claude,
    Codex,
    Gemini,
    OpenCode,
}

/// The minimum an adapter needs to know about an account to launch its CLI.
#[derive(Debug, Clone)]
pub struct AccountRef {
    pub id: Uuid,
    pub client: ClientKind,
    /// The account's config folder. `None` means the CLI's own default folder
    /// (e.g. the user's existing `~/.claude` login), so no isolation variable is set.
    pub config_dir: Option<PathBuf>,
}

/// Per-session launch options.
#[derive(Debug, Clone, Default)]
pub struct SpawnOptions {
    pub model: Option<String>,
    /// CLI conversation id to resume (`--resume <id>` for Claude).
    pub resume: Option<String>,
    /// With `resume`: continue in a new conversation that starts as a copy
    /// of it (`--fork-session` for Claude), leaving the original untouched.
    pub fork: bool,
    pub permission_mode: Option<String>,
    /// Reasoning effort (`--effort` for Claude: low … max). None = the CLI's default.
    pub effort: Option<String>,
    pub extra_args: Vec<String>,
}

/// What an adapter can do, so the UI can hide what does not apply.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Capabilities {
    pub chat: bool,
    pub permissions: bool,
    pub usage: bool,
    pub resume: bool,
    /// True when the client has no reliable chat mode and runs in a PTY instead.
    pub terminal_only: bool,
}

/// A running session plus the stream of its normalized events.
/// The receiver is handed out once, at spawn, so exactly one consumer owns it.
pub struct Spawned {
    pub session: Box<dyn AgentSession>,
    pub events: tokio::sync::mpsc::Receiver<AgentEvent>,
}

/// Errors an adapter can report.
#[derive(Debug, thiserror::Error)]
pub enum AdapterError {
    #[error("{0:?} CLI not found")]
    CliNotFound(ClientKind),
    #[error("failed to start the CLI: {0}")]
    Spawn(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("unexpected CLI output: {0}")]
    Protocol(String),
    #[error("not supported by this client: {0}")]
    Unsupported(&'static str),
}

/// Knows how to launch one kind of CLI.
#[async_trait]
pub trait AgentAdapter: Send + Sync {
    /// Static capabilities of this client.
    fn supports(&self) -> Capabilities;
    /// Launches the CLI for `account` in `project_dir`.
    async fn spawn(
        &self,
        account: &AccountRef,
        project_dir: &Path,
        options: SpawnOptions,
    ) -> Result<Spawned, AdapterError>;
    /// The command that runs the CLI interactively (the CLI view) for
    /// `account`, with the same options; `new_id` names a new conversation.
    fn interactive(
        &self,
        account: &AccountRef,
        options: &SpawnOptions,
        new_id: Option<&str>,
    ) -> Result<crate::accounts::claude::LaunchSpec, AdapterError>;
    /// Runs the CLI once, non-interactively, in `dir`: `prompt` as the
    /// instruction, `stdin` as its input. Returns the reply text, trimmed.
    async fn one_shot(
        &self,
        account: &AccountRef,
        dir: &Path,
        prompt: &str,
        stdin: &str,
    ) -> Result<String, AdapterError>;
}

/// Controls one running CLI process.
#[async_trait]
pub trait AgentSession: Send {
    /// Sends a user message (and optional attachment paths).
    async fn send_message(
        &mut self,
        text: &str,
        attachments: &[PathBuf],
    ) -> Result<(), AdapterError>;
    /// Answers a `PermissionRequest` event.
    async fn answer_permission(
        &mut self,
        id: &str,
        decision: PermissionDecision,
    ) -> Result<(), AdapterError>;
    /// Latest limits data seen in this session, if any.
    fn usage(&self) -> Option<UsageInfo>;
    /// Stops the current turn without ending the session.
    async fn interrupt(&mut self) -> Result<(), AdapterError>;
    /// Ends the session and makes sure the child process is gone.
    async fn shutdown(&mut self) -> Result<(), AdapterError>;
}
