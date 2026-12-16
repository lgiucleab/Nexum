//! Tauri commands: thin wrappers over accounts, projects, sessions and the
//! PTY. Every error reaches the frontend as `{ code, message }`; the code is
//! translated there (`errors.<code>` in the i18n files), the English message
//! is only for logs.

use crate::accounts::claude::AccountStatus;
use crate::accounts::login::{auth_status, login_command};
use crate::accounts::{self, Account, shared};
use crate::adapters::claude::ClaudeAdapter;
use crate::adapters::discovery::find_cli;
use crate::adapters::install;
use crate::adapters::pty::{PtyEvent, PtyService, command_args};
use crate::adapters::{AdapterError, AgentAdapter, ClientKind};
use crate::events::{AgentEvent, PermissionDecision};
use crate::files;
use crate::git;
use crate::layouts::{self, Layout};
use crate::projects::commands::{self as saved, SavedCommand};
use crate::projects::{self, Project};
use crate::queue;
use crate::sessions::messages::{self, StoredMessage};
use crate::sessions::service::{ServiceError, SessionService};
use crate::sessions::{self, NewSession, Session, sections};
use crate::storage::key::{OsKeyStore, open_or_create};
use crate::storage::{Db, StorageError};
use crate::sync::commands::SyncParts;
use crate::usage::{self, AccountUsage, UsageSnapshot};
use base64::Engine;
use serde::Serialize;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::State;
use tauri::ipc::Channel;
use uuid::Uuid;

/// An error as the frontend receives it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ApiError {
    pub code: String,
    pub message: String,
}

impl ApiError {
    /// An error with `code` and an English log message.
    pub(crate) fn new(code: &str, message: impl std::fmt::Display) -> Self {
        Self {
            code: code.into(),
            message: message.to_string(),
        }
    }
}

impl From<StorageError> for ApiError {
    fn from(e: StorageError) -> Self {
        Self::new(e.code(), e)
    }
}

impl From<ServiceError> for ApiError {
    fn from(e: ServiceError) -> Self {
        Self::new(e.code(), e)
    }
}

impl From<AdapterError> for ApiError {
    fn from(e: AdapterError) -> Self {
        let code = if matches!(e, AdapterError::CliNotFound(_)) {
            "cli.missing"
        } else {
            "cli.failed"
        };
        Self::new(code, e)
    }
}

impl From<files::FileError> for ApiError {
    fn from(e: files::FileError) -> Self {
        let code = match e {
            files::FileError::Outside => "command.bad_path",
            files::FileError::Private => "file.private",
            files::FileError::TooLarge | files::FileError::NotText => "file.no_preview",
            files::FileError::Io(_) => "file.failed",
        };
        Self::new(code, e)
    }
}

impl From<crate::attachments::AttachmentError> for ApiError {
    fn from(e: crate::attachments::AttachmentError) -> Self {
        Self::new(e.code(), e)
    }
}

impl From<crate::git::GitError> for ApiError {
    fn from(e: crate::git::GitError) -> Self {
        Self::new(e.code(), e)
    }
}

impl From<crate::market::MarketError> for ApiError {
    fn from(e: crate::market::MarketError) -> Self {
        Self::new(e.code(), e)
    }
}

impl From<crate::sync::SyncError> for ApiError {
    fn from(e: crate::sync::SyncError) -> Self {
        Self::from_sync(&e)
    }
}

impl ApiError {
    /// A sync error as the frontend receives it (also used for events).
    pub(crate) fn from_sync(e: &crate::sync::SyncError) -> Self {
        Self::new(e.code(), e)
    }
}

impl From<std::io::Error> for ApiError {
    fn from(e: std::io::Error) -> Self {
        Self::new("storage.io", e)
    }
}

/// Every error code the backend can send (each needs `errors.<code>` text).
pub const ERROR_CODES: &[&str] = &[
    "session.already_answered",
    "phone.sign_in",
    "phone.unreachable",
    "teams.invalid",
    "storage.key_unavailable",
    "storage.wrong_key",
    "storage.sql",
    "storage.io",
    "account.in_use",
    "session.not_found",
    "session.busy",
    "cli.missing",
    "cli.failed",
    "git.missing",
    "git.not_repo",
    "git.failed",
    "git.timeout",
    "git.empty_message",
    "git.no_changes",
    "market.invalid_id",
    "market.unsupported",
    "market.command_changed",
    "market.needs_confirmation",
    "market.mixed_providers",
    "market.catalog_failed",
    "market.cli_failed",
    "sync.signed_out",
    "sync.disabled",
    "sync.network",
    "sync.untrusted",
    "sync.wiped",
    "sync.removed",
    "sync.server",
    "sync.sign_in_failed",
    "sync.cancelled",
    "sync.account_deleted",
    "sync.wrong_recovery_key",
    "sync.code_mismatch",
    "sync.pro_required",
    "sync.billing_not_set_up",
    "sync.bad_code",
    "sync.code_expired",
    "sync.too_many_tries",
    "sync.bad_email",
    "sync.email_failed",
    "command.bad_icon",
    "command.bad_path",
    "file.private",
    "file.failed",
    "shared.not_claude",
    "shared.same_folder",
    "shared.copy_failed",
    "profile.invalid_photo",
    "editor.not_found",
    "editor.failed",
    "task.stopped",
];

/// What the commands work with once the database is open.
pub struct Ready {
    pub db: Arc<Db>,
    /// Nexum's data folder (database, account folders).
    pub data_dir: PathBuf,
    pub sessions: SessionService,
    /// The Nexum account for sync; `None` when this build has no `sync.toml` values.
    /// Sync; `None` when this build has no `sync.toml` values.
    pub sync: Option<SyncParts>,
}

/// App state. A startup failure (e.g. the OS secret store refused) is kept
/// and returned by every command, so the window can show it translated.
pub struct AppState(pub Result<Ready, ApiError>);

impl AppState {
    /// Opens (or creates) the database in `data_dir`.
    pub fn open(data_dir: PathBuf) -> Self {
        Self(Self::try_open(data_dir))
    }

    fn try_open(data_dir: PathBuf) -> Result<Ready, ApiError> {
        std::fs::create_dir_all(&data_dir)?;
        // Pasted files staged by a past run and never sent.
        let _ = std::fs::remove_dir_all(data_dir.join("attachments").join("staging"));
        let db = Arc::new(open_or_create(&data_dir.join("nexum.db"), &OsKeyStore)?);
        // Attachments and profile files are encrypted at rest (older plain ones get sealed here).
        crate::sealed::init(&db, &data_dir)?;
        let sessions = SessionService::new(db.clone(), Arc::new(adapter_for));
        let sync = SyncParts::new(db.clone(), data_dir.clone());
        Ok(Ready {
            db,
            data_dir,
            sessions,
            sync,
        })
    }

    /// The open state, or the startup error.
    pub(crate) fn ready(&self) -> Result<&Ready, ApiError> {
        self.0.as_ref().map_err(Clone::clone)
    }
}

/// The adapter for a client: Claude Code and OpenCode have chat adapters.
fn adapter_for(client: ClientKind) -> Result<Box<dyn AgentAdapter>, AdapterError> {
    match client {
        ClientKind::Claude => Ok(Box::new(ClaudeAdapter::default())),
        ClientKind::OpenCode => Ok(Box::new(
            crate::adapters::opencode::OpenCodeAdapter::default(),
        )),
        _ => Err(AdapterError::Unsupported(
            "chat needs Claude Code or OpenCode",
        )),
    }
}

/// Adds an account. `use_default_login` = the CLI's existing login (no
/// folder); otherwise Nexum creates an empty folder for a new sign-in.
pub fn add_account(
    db: &Db,
    data_dir: &Path,
    client: ClientKind,
    name: &str,
    color: &str,
    use_default_login: bool,
) -> Result<Account, ApiError> {
    let dir = accounts::new_config_dir(data_dir, use_default_login)?;
    Ok(accounts::create(db, client, name, color, dir)?)
}

/// A message on a PTY channel. Bytes are base64 because terminal output is
/// not guaranteed to be valid UTF-8 at chunk boundaries.
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PtyMessage {
    Data { data: String },
    Exit { code: Option<u32> },
}

/// The user's default shell: `$SHELL` on macOS/Linux, `%COMSPEC%` on Windows.
/// Never assumes bash (rule 4).
pub(crate) fn default_shell() -> PathBuf {
    let var = if cfg!(windows) { "COMSPEC" } else { "SHELL" };
    std::env::var_os(var)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(if cfg!(windows) { "cmd.exe" } else { "/bin/sh" }))
}

/// The user's home folder, used as the terminal's starting folder.
pub(crate) fn home_dir() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

/// Starts `program` in a PTY and streams its output to `on_output`.
/// `on_exit` runs once the program ends, after the frontend is told.
#[allow(clippy::too_many_arguments)]
pub(crate) fn open_pty(
    pty: &PtyService,
    program: &Path,
    args: &[OsString],
    env: &[(OsString, OsString)],
    cwd: &Path,
    cols: u16,
    rows: u16,
    on_output: Channel<PtyMessage>,
    on_exit: Option<Box<dyn Fn() + Send + Sync>>,
) -> Result<String, ApiError> {
    // Tell the program it is talking to a capable terminal (xterm.js).
    let mut env = env.to_vec();
    env.push(("TERM".into(), "xterm-256color".into()));
    pty.open(
        program,
        args,
        cwd,
        &env,
        cols,
        rows,
        Box::new(move |event| {
            let exited = matches!(event, PtyEvent::Exit(_));
            let msg = match event {
                PtyEvent::Data(d) => PtyMessage::Data {
                    data: base64::engine::general_purpose::STANDARD.encode(d),
                },
                PtyEvent::Exit(code) => PtyMessage::Exit { code },
            };
            let _ = on_output.send(msg);
            if exited && let Some(f) = &on_exit {
                f();
            }
        }),
    )
    .map_err(ApiError::from)
}

/// Fails early if the app could not open its database.
#[tauri::command]
pub fn app_status(state: State<'_, AppState>) -> Result<(), ApiError> {
    state.ready().map(|_| ())
}

/// The folder a project's terminals start in.
fn project_dir(ready: &Ready, id: Uuid) -> Result<PathBuf, ApiError> {
    Ok(projects::get(&ready.db, id)?
        .and_then(|p| p.path)
        .ok_or(ServiceError::NotFound(id))?)
}

/// Opens the user's shell in a PTY: in a session's worktree (else its
/// project's folder), in a project's folder, else in the home folder.
#[tauri::command]
pub fn pty_open_shell(
    state: State<'_, AppState>,
    pty: State<'_, PtyService>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    cols: u16,
    rows: u16,
    on_output: Channel<PtyMessage>,
) -> Result<String, ApiError> {
    let cwd = if session_id.is_some() || project_id.is_some() {
        git_dir(state.ready()?, session_id, project_id)?
    } else {
        home_dir()
    };
    open_pty(
        &pty,
        &default_shell(),
        &[],
        &[],
        &cwd,
        cols,
        rows,
        on_output,
        None,
    )
}

/// Sends typed input to a PTY.
#[tauri::command]
pub fn pty_write(pty: State<'_, PtyService>, id: String, data: String) -> Result<(), ApiError> {
    Ok(pty.write(&id, data.as_bytes())?)
}

/// Resizes a PTY to match the terminal view.
#[tauri::command]
pub fn pty_resize(
    pty: State<'_, PtyService>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), ApiError> {
    Ok(pty.resize(&id, cols, rows)?)
}

/// Kills a PTY's program.
#[tauri::command]
pub fn pty_kill(pty: State<'_, PtyService>, id: String) -> Result<(), ApiError> {
    Ok(pty.kill(&id)?)
}

/// Every account.
#[tauri::command]
pub fn accounts_list(state: State<'_, AppState>) -> Result<Vec<Account>, ApiError> {
    Ok(accounts::list(&state.ready()?.db)?)
}

/// Adds an account (see [`add_account`]).
#[tauri::command]
pub fn accounts_add(
    state: State<'_, AppState>,
    client: ClientKind,
    name: String,
    color: String,
    use_default_login: bool,
) -> Result<Account, ApiError> {
    let r = state.ready()?;
    add_account(&r.db, &r.data_dir, client, &name, &color, use_default_login)
}

/// Renames, recolors or re-icons an account. An icon is one short glyph.
#[tauri::command]
pub fn accounts_update(
    state: State<'_, AppState>,
    id: Uuid,
    name: String,
    color: String,
    icon: Option<String>,
) -> Result<(), ApiError> {
    if icon
        .as_ref()
        .is_some_and(|i| i.is_empty() || i.chars().count() > 2)
    {
        return Err(ApiError::new("command.bad_icon", "an icon is one glyph"));
    }
    Ok(accounts::update(
        &state.ready()?.db,
        id,
        &name,
        &color,
        icon.as_deref(),
    )?)
}

/// One shared-config item as the source has it: its file count, or None
/// when the source lacks it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedItem {
    name: &'static str,
    count: Option<usize>,
}

/// How each of a target account's items compares with the source's
/// (None where the source lacks the item), in `ITEMS` order.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedTarget {
    account_id: Uuid,
    states: Vec<Option<shared::ItemState>>,
}

/// What the "Share config" dialog shows for one source account.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedStatus {
    items: Vec<SharedItem>,
    targets: Vec<SharedTarget>,
    hooks: Vec<shared::HookWarning>,
}

/// A Claude account's config folder; other CLIs keep theirs elsewhere.
fn claude_dir(r: &Ready, id: Uuid) -> Result<(Account, PathBuf), ApiError> {
    let a = account(r, id)?;
    if a.client != ClientKind::Claude {
        return Err(ApiError::new(
            "shared.not_claude",
            "only Claude accounts share config",
        ));
    }
    let dir = shared::account_dir(a.config_dir.as_deref(), &home_dir());
    Ok((a, dir))
}

/// Whether two account folders are the same folder (through links, `..` or
/// case on macOS/Windows). A folder that doesn't exist yet is compared as written.
fn same_dir(a: &Path, b: &Path) -> bool {
    let real = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    real(a) == real(b)
}

/// The source's shared items, how every other Claude account compares, and
/// the source's hooks that name its own folder.
// `async`: it reads whole folders, which must not freeze the window.
#[tauri::command(async)]
pub fn shared_config_status(
    state: State<'_, AppState>,
    source: Uuid,
) -> Result<SharedStatus, ApiError> {
    let r = state.ready()?;
    let (_, from) = claude_dir(r, source)?;
    let targets = accounts::list(&r.db)?
        .into_iter()
        .filter(|a| a.client == ClientKind::Claude && a.id != source)
        .map(|a| {
            let to = shared::account_dir(a.config_dir.as_deref(), &home_dir());
            SharedTarget {
                account_id: a.id,
                states: shared::ITEMS
                    .iter()
                    .map(|i| shared::compare(&from, &to, i))
                    .collect(),
            }
        })
        .collect();
    let settings = std::fs::read_to_string(from.join("settings.json")).unwrap_or_default();
    Ok(SharedStatus {
        items: shared::ITEMS
            .iter()
            .map(|&name| SharedItem {
                name,
                count: shared::count(&from, name),
            })
            .collect(),
        targets,
        hooks: shared::hook_warnings(&settings, &from),
    })
}

/// How a copy went: how many replaced items were backed up.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedCopied {
    backed_up: usize,
}

/// Copies `items` from `source` to each of `targets` (see `shared::copy`).
#[tauri::command(async)]
pub fn shared_config_copy(
    state: State<'_, AppState>,
    source: Uuid,
    targets: Vec<Uuid>,
    items: Vec<String>,
) -> Result<SharedCopied, ApiError> {
    let r = state.ready()?;
    let (_, from) = claude_dir(r, source)?;
    let items: Vec<&str> = items.iter().map(String::as_str).collect();
    // Checked for every target before any copy, so a bad one changes nothing.
    let mut dirs = Vec::new();
    for id in targets {
        let (_, to) = claude_dir(r, id)?;
        // Copying a folder onto itself would move the source into its own backup.
        if same_dir(&to, &from) {
            return Err(ApiError::new(
                "shared.same_folder",
                "that account uses the same folder",
            ));
        }
        dirs.push(to);
    }
    let stamp = chrono::Local::now().format("%Y-%m-%d-%H%M%S").to_string();
    let mut backed_up = 0;
    for to in dirs {
        backed_up += shared::copy(&from, &to, &items, &stamp)
            .map_err(|e| ApiError::new("shared.copy_failed", e))?;
    }
    Ok(SharedCopied { backed_up })
}

/// Forgets an account (its folder stays on disk).
#[tauri::command]
pub fn accounts_remove(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    Ok(accounts::remove(&state.ready()?.db, id)?)
}

/// Looks up an account or fails with `session.not_found`-style code.
pub(crate) fn account(r: &Ready, id: Uuid) -> Result<Account, ApiError> {
    accounts::get(&r.db, id)?.ok_or_else(|| ServiceError::NotFound(id).into())
}

/// Asks the account's CLI whether it is signed in; `None` = it cannot tell.
#[tauri::command]
pub async fn accounts_status(
    state: State<'_, AppState>,
    id: Uuid,
) -> Result<Option<AccountStatus>, ApiError> {
    let a = account(state.ready()?, id)?;
    // Gemini and OpenCode have no status command: unknown, CLI or not.
    if matches!(a.client, ClientKind::Gemini | ClientKind::OpenCode) {
        return Ok(None);
    }
    let cli = find_cli(a.client, None).ok_or(AdapterError::CliNotFound(a.client))?;
    Ok(auth_status(&cli, &a.to_ref(), &[]).await?)
}

/// What the setup dialog needs to know about one CLI on this device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientCheck {
    pub installed: bool,
    /// How to install it without admin rights; `None` = show the steps.
    pub method: Option<install::Method>,
    pub node: install::NodeState,
    /// Every official command for this OS, in order, for the manual steps.
    pub commands: Vec<String>,
}

/// Is `client` installed, and if not, which install method works here?
/// Runs off the main thread (`async`): the probe can take a few seconds.
// shortcut: no cache, since probe runs only for missing CLIs on an explicit dialog open; add one if the dialog ever re-checks in a loop.
#[tauri::command(async)]
pub fn clients_check(client: ClientKind) -> ClientCheck {
    if find_cli(client, None).is_some() {
        return ClientCheck {
            installed: true,
            method: None,
            node: install::NodeState::Ok,
            commands: Vec::new(),
        };
    }
    let (method, node) = install::pick(client, &install::probe());
    ClientCheck {
        installed: false,
        method,
        node,
        commands: install::methods(client, cfg!(windows))
            .iter()
            .map(|m| m.text())
            .collect(),
    }
}

/// Installs `client` in a visible PTY with the method this machine allows.
/// The command is recomputed here from the compiled-in table: the webview
/// never sends command text. The exit code arrives as `PtyMessage::Exit`.
#[tauri::command]
pub fn clients_install(
    pty: State<'_, PtyService>,
    client: ClientKind,
    cols: u16,
    rows: u16,
    on_output: Channel<PtyMessage>,
) -> Result<String, ApiError> {
    let no_method = || ApiError::new("clients.no_method", "no install method without admin");
    let method = install::pick(client, &install::probe())
        .0
        .ok_or_else(no_method)?;
    let (program, args): (PathBuf, Vec<OsString>) = match method {
        install::Method::Script { command } if cfg!(windows) => (
            "powershell".into(),
            ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command"]
                .into_iter()
                .map(OsString::from)
                .chain([command.into()])
                .collect(),
        ),
        install::Method::Script { command } => {
            ("/bin/sh".into(), vec!["-c".into(), command.into()])
        }
        install::Method::Npm { package, .. } => (
            which::which("npm").map_err(|_| no_method())?,
            vec!["install".into(), "-g".into(), package.into()],
        ),
    };
    open_pty(
        &pty,
        &program,
        &args,
        &[],
        &home_dir(),
        cols,
        rows,
        on_output,
        None,
    )
}

/// Starts the account's sign-in (the CLI's own login) in a PTY.
#[tauri::command]
pub fn accounts_login(
    state: State<'_, AppState>,
    pty: State<'_, PtyService>,
    id: Uuid,
    cols: u16,
    rows: u16,
    on_output: Channel<PtyMessage>,
) -> Result<String, ApiError> {
    let a = account(state.ready()?, id)?;
    let cli = find_cli(a.client, None).ok_or(AdapterError::CliNotFound(a.client))?;
    let spec = login_command(&cli, &a.to_ref());
    open_pty(
        &pty,
        &spec.program,
        &spec.args,
        &spec.env,
        &home_dir(),
        cols,
        rows,
        on_output,
        None,
    )
}

/// Every project.
#[tauri::command]
pub fn projects_list(state: State<'_, AppState>) -> Result<Vec<Project>, ApiError> {
    Ok(projects::list(&state.ready()?.db)?)
}

/// Adds a project folder.
#[tauri::command]
pub fn projects_add(state: State<'_, AppState>, path: PathBuf) -> Result<Project, ApiError> {
    if !path.is_dir() {
        return Err(ApiError::new(
            "storage.io",
            format!("not a folder: {}", path.display()),
        ));
    }
    Ok(projects::add(&state.ready()?.db, &path)?)
}

/// A code editor installed on this machine, as the UI lists it.
#[derive(Serialize)]
pub struct EditorInfo {
    pub id: &'static str,
    pub name: &'static str,
}

/// The code editors installed on this machine.
#[tauri::command]
pub fn editors_list() -> Vec<EditorInfo> {
    crate::editors::detect_here()
        .iter()
        .map(|e| EditorInfo {
            id: e.id,
            name: e.name,
        })
        .collect()
}

/// Opens a session's worktree (or a project's folder) in a code editor, on `path` (relative to the
/// folder) when given. The folder comes from storage, never from the frontend; `path` is checked
/// like the preview's `files_read`.
#[tauri::command]
pub fn editor_open(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    editor_id: String,
    path: Option<String>,
) -> Result<(), ApiError> {
    // Same folder the git commands use: a session's worktree, else the project's folder.
    let (dir, extra) = project_folder(state.ready()?, session_id, project_id)?;
    crate::editors::open(&editor_id, &dir, path.as_deref(), &home_dir(), &extra)
}

/// Forgets a project (the folder is untouched).
#[tauri::command]
pub fn projects_remove(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    Ok(projects::remove(&state.ready()?.db, id)?)
}

/// Every queued prompt, soonest first.
#[tauri::command]
pub fn queue_list(state: State<'_, AppState>) -> Result<Vec<queue::QueueItem>, ApiError> {
    Ok(queue::list(&state.ready()?.db)?)
}

/// Queues `prompt` in `session_id` until `run_after` (Unix ms).
#[tauri::command]
pub fn queue_add(
    state: State<'_, AppState>,
    session_id: Uuid,
    prompt: String,
    run_after: i64,
    window: String,
) -> Result<queue::QueueItem, ApiError> {
    let ready = state.ready()?;
    let item = queue::add(&ready.db, session_id, &prompt, run_after, &window)?;
    local_change(ready);
    Ok(item)
}

/// Drops a queued prompt (sent or cancelled).
#[tauri::command]
pub fn queue_remove(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    let ready = state.ready()?;
    queue::remove(&ready.db, id)?;
    local_change(ready);
    Ok(())
}

/// Shows an OS notification (texts come translated from the UI). Runs on the
/// Rust side so the webview needs no notification permission. Failures are
/// ignored: a missed notification must never break a send.
#[tauri::command]
pub fn notify(app: tauri::AppHandle, title: String, body: String) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
}

/// Pushes a local change soon, so other devices see it without waiting for a poll.
fn local_change(ready: &Ready) {
    if let Some(p) = &ready.sync {
        p.signal(crate::sync::engine::Signal::LocalChange);
    }
}

/// Opens the OS folder picker. Runs on the Rust side so the webview itself
/// gets no file-system permission. None = the user cancelled.
#[tauri::command]
pub async fn projects_pick_folder(app: tauri::AppHandle) -> Option<PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |folder| {
        let _ = tx.send(folder);
    });
    rx.await.ok().flatten().and_then(|f| f.into_path().ok())
}

/// Opens the OS file picker for chat attachments (images, Markdown, PDF).
/// Rust side, like [`projects_pick_folder`]. Empty = the user cancelled.
#[tauri::command]
pub async fn attachments_pick(
    app: tauri::AppHandle,
    picked: State<'_, crate::attachments::Picked>,
) -> Result<Vec<PathBuf>, ApiError> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("", &["png", "jpg", "jpeg", "gif", "webp", "md", "pdf"])
        .pick_files(move |files| {
            let _ = tx.send(files);
        });
    let files = rx.await.ok().flatten().unwrap_or_default();
    let paths: Vec<PathBuf> = files
        .into_iter()
        .filter_map(|f| f.into_path().ok())
        .collect();
    picked.grant(paths.clone());
    Ok(paths)
}

/// Sessions whose conversation text mentions `query` (sidebar search).
#[tauri::command]
pub fn messages_search(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<sessions::messages::SearchHit>, ApiError> {
    Ok(sessions::messages::search(&state.ready()?.db, &query)?)
}

/// A project's sessions.
#[tauri::command]
pub fn sessions_list(
    state: State<'_, AppState>,
    project_id: Uuid,
) -> Result<Vec<Session>, ApiError> {
    Ok(sessions::list(&state.ready()?.db, project_id)?)
}

/// Creates a session (no process until the first message).
#[tauri::command]
pub async fn sessions_create(
    state: State<'_, AppState>,
    new: NewSession,
) -> Result<Session, ApiError> {
    let r = state.ready()?;
    Ok(r.sessions.create(new, &r.data_dir).await?)
}

/// Removes a session's worktree and branch (refused while it runs).
#[tauri::command]
pub async fn sessions_delete_worktree(
    state: State<'_, AppState>,
    id: Uuid,
) -> Result<(), ApiError> {
    Ok(state.ready()?.sessions.delete_worktree(id).await?)
}

/// What `sessions_continue_here` returns: the new session and its first message.
#[derive(serde::Serialize)]
pub struct Continued {
    pub session: Session,
    pub text: String,
}

/// "Continue here" for a session from another device (see
/// `SessionService::continue_here`). Uses `account_id`'s usage once.
#[tauri::command]
pub async fn sessions_continue_here(
    state: State<'_, AppState>,
    session_id: Uuid,
    account_id: Uuid,
) -> Result<Continued, ApiError> {
    let (session, text) = state
        .ready()?
        .sessions
        .continue_here(session_id, account_id)
        .await?;
    Ok(Continued { session, text })
}

/// "Hand off" a session to another account (see `SessionService::hand_off`).
/// Uses `account_id`'s usage once.
#[tauri::command]
pub async fn sessions_hand_off(
    state: State<'_, AppState>,
    session_id: Uuid,
    account_id: Uuid,
) -> Result<Continued, ApiError> {
    let (session, text) = state
        .ready()?
        .sessions
        .hand_off(session_id, account_id)
        .await?;
    Ok(Continued { session, text })
}

/// "Ask about this chat" in a side chat (see `SessionService::side_context`).
/// Uses `account_id`'s usage once.
#[tauri::command]
pub async fn sessions_side_context(
    state: State<'_, AppState>,
    session_id: Uuid,
    account_id: Uuid,
) -> Result<String, ApiError> {
    Ok(state
        .ready()?
        .sessions
        .side_context(session_id, account_id)
        .await?)
}

/// "Open as chat": a side chat becomes an ordinary chat.
#[tauri::command]
pub async fn sessions_open_as_chat(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    sessions::clear_parent(&state.ready()?.db, id)?;
    Ok(())
}

/// A chat-menu change: rename, pin, unread, archive, section, nest, keep awake.
#[tauri::command]
pub fn sessions_update(
    state: State<'_, AppState>,
    id: Uuid,
    patch: sessions::SessionPatch,
) -> Result<(), ApiError> {
    let ready = state.ready()?;
    sessions::update(&ready.db, id, patch)?;
    local_change(ready);
    Ok(())
}

/// Deletes a chat and its messages (stops its CLI first); with
/// `remove_worktree`, also its worktree unless another chat shares it.
#[tauri::command]
pub async fn sessions_delete(
    state: State<'_, AppState>,
    id: Uuid,
    remove_worktree: bool,
) -> Result<(), ApiError> {
    let ready = state.ready()?;
    ready.sessions.delete(id, remove_worktree).await?;
    local_change(ready);
    Ok(())
}

/// "Fork": a new chat that starts with this chat's conversation.
#[tauri::command]
pub async fn sessions_fork(state: State<'_, AppState>, id: Uuid) -> Result<Session, ApiError> {
    let ready = state.ready()?;
    let session = ready.sessions.fork(id).await?;
    local_change(ready);
    Ok(session)
}

/// A project's sidebar sections, in order.
#[tauri::command]
pub fn sections_list(
    state: State<'_, AppState>,
    project_id: Uuid,
) -> Result<Vec<sections::Section>, ApiError> {
    Ok(sections::list(&state.ready()?.db, project_id)?)
}

/// Adds a sidebar section at the end of the project's list.
#[tauri::command]
pub fn sections_create(
    state: State<'_, AppState>,
    project_id: Uuid,
    name: String,
) -> Result<sections::Section, ApiError> {
    let ready = state.ready()?;
    let section = sections::create(&ready.db, project_id, &name)?;
    local_change(ready);
    Ok(section)
}

/// Renames a sidebar section.
#[tauri::command]
pub fn sections_rename(state: State<'_, AppState>, id: Uuid, name: String) -> Result<(), ApiError> {
    let ready = state.ready()?;
    sections::rename(&ready.db, id, &name)?;
    local_change(ready);
    Ok(())
}

/// Deletes a sidebar section; its chats go back to the project.
#[tauri::command]
pub fn sections_delete(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    let ready = state.ready()?;
    sections::delete(&ready.db, id)?;
    local_change(ready);
    Ok(())
}

/// Picks this device's folder for a synced project that has none yet. The
/// picker runs here so the frontend never sends a path. False = cancelled.
#[tauri::command]
pub async fn projects_set_path(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: Uuid,
) -> Result<bool, ApiError> {
    let Some(path) = projects_pick_folder(app).await else {
        return Ok(false);
    };
    projects::set_path(&state.ready()?.db, id, &path)?;
    Ok(true)
}

/// A session's stored history.
#[tauri::command]
pub fn sessions_messages(
    state: State<'_, AppState>,
    id: Uuid,
) -> Result<Vec<StoredMessage>, ApiError> {
    Ok(messages::list(&state.ready()?.db, id)?)
}

/// Sends a message; the session's events stream to `on_event`.
#[tauri::command]
pub async fn sessions_send(
    state: State<'_, AppState>,
    id: Uuid,
    text: String,
    attachments: Option<Vec<crate::attachments::AttachmentSource>>,
    picked: State<'_, crate::attachments::Picked>,
    on_event: Channel<AgentEvent>,
) -> Result<(), ApiError> {
    let r = state.ready()?;
    let attachments = attachments.unwrap_or_default();
    picked.check(&attachments)?;
    let sink = Arc::new(move |e: &AgentEvent| {
        let _ = on_event.send(e.clone());
    });
    // Copied before sending, so the stored message points at files that exist.
    let (home, extra) = (home_dir(), [r.data_dir.clone()]);
    let saved = crate::attachments::save(
        &r.data_dir.join("attachments").join(id.to_string()),
        &attachments,
        &|p| files::is_private(p, &home, &extra),
    )?;
    // A failed send keeps its copies: the user message is already stored and shows them.
    Ok(r.sessions.send_with(id, &text, saved, sink).await?)
}

/// Saves a pasted or dropped file for sending. The bytes come as the raw
/// request body (a JSON number array would stall on a large PDF) and the file
/// name as the `x-name` header, percent-encoded. Returns the staged path,
/// which can then be sent like a picked file.
#[tauri::command]
pub async fn attachments_stage(
    request: tauri::ipc::Request<'_>,
    state: State<'_, AppState>,
    picked: State<'_, crate::attachments::Picked>,
) -> Result<PathBuf, ApiError> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(ApiError::new(
            "command.bad_path",
            "expected the file's bytes",
        ));
    };
    let name = request
        .headers()
        .get("x-name")
        .and_then(|v| v.to_str().ok())
        .map(crate::attachments::percent_decode)
        .unwrap_or_default();
    let dir = state.ready()?.data_dir.join("attachments").join("staging");
    let path = crate::attachments::stage(&dir, &name, bytes)?;
    picked.grant(vec![path.clone()]);
    Ok(path)
}

/// An attachment's bytes, for showing it in the chat. Only files in Nexum's
/// attachments folder can be read.
#[tauri::command]
pub async fn attachments_read(
    state: State<'_, AppState>,
    path: PathBuf,
) -> Result<tauri::ipc::Response, ApiError> {
    let bytes = crate::attachments::read(&state.ready()?.data_dir, &path)?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Answers a pending permission request.
#[tauri::command]
pub async fn sessions_answer_permission(
    state: State<'_, AppState>,
    id: Uuid,
    request_id: String,
    decision: PermissionDecision,
) -> Result<(), ApiError> {
    Ok(state
        .ready()?
        .sessions
        .answer_permission(id, &request_id, decision)
        .await?)
}

/// Ends a session's CLI process.
#[tauri::command]
pub async fn sessions_stop(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    Ok(state.ready()?.sessions.stop(id).await?)
}

/// Opens a session in the CLI view: the real CLI, interactive, in a PTY,
/// resuming the chat's conversation. When it exits the chat may send again.
#[tauri::command]
pub async fn sessions_open_cli(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    pty: State<'_, PtyService>,
    id: Uuid,
    cols: u16,
    rows: u16,
    on_output: Channel<PtyMessage>,
) -> Result<String, ApiError> {
    let sessions = &state.ready()?.sessions;
    let launch = sessions.open_cli(id).await?;
    let token = launch.token;
    let on_exit = Box::new(move || {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            use tauri::Manager;
            if let Ok(ready) = &app.state::<AppState>().0 {
                // Only this view's exit: a newer view of the session may be open.
                let _ = ready.sessions.close_cli(id, Some(token)).await;
            }
        });
    });
    let opened = open_pty(
        &pty,
        &launch.spec.program,
        &launch.spec.args,
        &launch.spec.env,
        &launch.cwd,
        cols,
        rows,
        on_output,
        Some(on_exit),
    );
    if opened.is_err() {
        // No terminal means no CLI view: don't leave the chat blocked.
        sessions.close_cli(id, Some(token)).await?;
    }
    opened
}

/// Marks the CLI view closed (the frontend killed its terminal).
#[tauri::command]
pub async fn sessions_close_cli(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    Ok(state.ready()?.sessions.close_cli(id, None).await?)
}

/// The folder a git command works in: the session's (its worktree, else
/// its project) when one is given, else the project's.
fn git_dir(
    ready: &Ready,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
) -> Result<PathBuf, ApiError> {
    if let Some(id) = session_id {
        let session = sessions::get(&ready.db, id)?.ok_or(ServiceError::NotFound(id))?;
        return Ok(ready.sessions.work_dir(&session)?);
    }
    let id = project_id.ok_or_else(|| ApiError::new("session.not_found", "no target"))?;
    project_dir(ready, id)
}

/// The git state of a session's or a project's folder; None if not a repo.
#[tauri::command]
pub async fn git_status(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
) -> Result<Option<git::GitStatus>, ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    Ok(git::status(&dir).await?)
}

/// The project files the composer's `@` picker offers; None if not a repo.
#[tauri::command]
pub async fn git_files(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
) -> Result<Option<Vec<String>>, ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    Ok(git::files(&dir).await?)
}

/// Lines changed in a project's own folder, for the sidebar.
#[tauri::command]
pub async fn git_counts(
    state: State<'_, AppState>,
    project_id: Uuid,
) -> Result<Option<git::DiffCounts>, ApiError> {
    let dir = project_dir(state.ready()?, project_id)?;
    Ok(git::diff_counts(&dir, None).await?)
}

/// Lines changed in a session's worktree since it left the project folder's
/// branch: its commits, uncommitted edits and untracked files.
#[tauri::command]
pub async fn git_worktree_counts(
    state: State<'_, AppState>,
    session_id: Uuid,
) -> Result<Option<git::DiffCounts>, ApiError> {
    let ready = state.ready()?;
    let session =
        sessions::get(&ready.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
    let dir = ready.sessions.work_dir(&session)?;
    // The base is the project folder's branch, as for Open PR and Merge. Detached (no branch):
    // the worktree's own HEAD counts instead, so only uncommitted work shows.
    let base = git::status(&project_dir(ready, session.project_id)?)
        .await?
        .and_then(|s| s.branch);
    Ok(git::diff_counts(&dir, base.as_deref()).await?)
}

/// Commits every change in the target folder.
#[tauri::command]
pub async fn git_commit(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    message: String,
) -> Result<(), ApiError> {
    if message.trim().is_empty() {
        return Err(ApiError::new("git.empty_message", "empty commit message"));
    }
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    Ok(git::commit_all(&dir, &message).await?)
}

/// Fast-forwards the target folder from its upstream.
#[tauri::command]
pub async fn git_pull(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
) -> Result<(), ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    Ok(git::pull(&dir).await?)
}

/// Pushes the target folder's branch.
#[tauri::command]
pub async fn git_push(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
) -> Result<(), ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    Ok(git::push(&dir).await?)
}

/// A commit message for a session's changes, written by its CLI.
#[tauri::command]
pub async fn git_write_message(
    state: State<'_, AppState>,
    session_id: Uuid,
) -> Result<String, ApiError> {
    Ok(state
        .ready()?
        .sessions
        .write_commit_message(session_id)
        .await?)
}

/// The background tasks the frontend can't see itself (one-shot runs).
#[tauri::command]
pub fn tasks_list(state: State<'_, AppState>) -> Result<Vec<crate::tasks::Task>, ApiError> {
    Ok(state.ready()?.sessions.tasks.list())
}

/// Stops a running one-shot (its CLI's process tree is killed).
#[tauri::command]
pub fn tasks_stop(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    state.ready()?.sessions.tasks.stop(id);
    Ok(())
}

/// Removes a finished task's row.
#[tauri::command]
pub fn tasks_dismiss(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    state.ready()?.sessions.tasks.dismiss(id);
    Ok(())
}

/// One changed file's chunks in the target folder, for the Review screen.
#[tauri::command]
pub async fn review_diff(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    path: String,
) -> Result<git::review::FileDiff, ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    Ok(git::review::file_diff(&dir, &path).await?)
}

/// Keeps, unkeeps or undoes one chunk with the patch `review_diff` gave it.
#[tauri::command]
pub async fn review_apply(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    patch: String,
    action: git::review::Action,
) -> Result<(), ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    Ok(git::review::apply(&dir, &patch, action).await?)
}

/// Keeps (`undo` false) or undoes a whole file.
#[tauri::command]
pub async fn review_file(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    path: String,
    undo: bool,
) -> Result<(), ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    if undo {
        git::review::undo_file(&dir, &path).await?;
    } else {
        git::review::keep_file(&dir, &path).await?;
    }
    Ok(())
}

/// A session's worktree branch, its folder and its project's folder; fails
/// for a session without its own worktree or with uncommitted work there.
async fn worktree_parts(
    ready: &Ready,
    session_id: Uuid,
) -> Result<(String, PathBuf, PathBuf), ApiError> {
    let session =
        sessions::get(&ready.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
    let (Some(path), Some(branch)) = (session.worktree_path, session.branch) else {
        return Err(ApiError::new(
            "git.no_worktree",
            "the session has no worktree",
        ));
    };
    let clean = git::status(&path)
        .await?
        .is_some_and(|s| s.files.is_empty());
    if !clean {
        return Err(ApiError::new(
            "git.uncommitted",
            "commit the worktree's changes first",
        ));
    }
    Ok((branch, path, project_dir(ready, session.project_id)?))
}

/// Merges a session's worktree branch into the project folder's branch;
/// true when it stopped on conflicts.
#[tauri::command]
pub async fn git_merge_worktree(
    state: State<'_, AppState>,
    session_id: Uuid,
) -> Result<bool, ApiError> {
    let (branch, _, project) = worktree_parts(state.ready()?, session_id).await?;
    Ok(git::merge::merge(&project, &branch).await?)
}

/// Pushes a session's worktree branch and opens a PR into the project
/// folder's branch with gh; returns the PR's URL.
#[tauri::command]
pub async fn git_open_pr(state: State<'_, AppState>, session_id: Uuid) -> Result<String, ApiError> {
    let (branch, path, project) = worktree_parts(state.ready()?, session_id).await?;
    let base = git::status(&project)
        .await?
        .and_then(|s| s.branch)
        .ok_or_else(|| {
            ApiError::new(
                "git.detached",
                "the project folder has no branch checked out",
            )
        })?;
    Ok(git::pr::open(&path, &branch, &base).await?)
}

/// Pulls with a merge when a fast-forward isn't possible; true on conflicts.
#[tauri::command]
pub async fn git_pull_merge(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
) -> Result<bool, ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    Ok(git::merge::pull_merge(&dir).await?)
}

/// Finishes (`abort` false: commits) or aborts the merge in progress.
#[tauri::command]
pub async fn git_merge_end(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    abort: bool,
) -> Result<(), ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    if abort {
        git::merge::abort(&dir).await?;
    } else {
        git::merge::finish(&dir).await?;
    }
    Ok(())
}

/// One conflicted file's parts.
#[tauri::command]
pub async fn conflict_file(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    path: String,
) -> Result<git::merge::ConflictFile, ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    Ok(git::merge::conflict_file(&dir, &path).await?)
}

/// Resolves conflict `index` of a file (or, with no index, the whole file)
/// with one side.
#[tauri::command]
pub async fn conflict_resolve(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    path: String,
    index: Option<usize>,
    seen: Option<git::merge::Seen>,
    side: git::merge::Side,
) -> Result<(), ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    match index {
        Some(i) => git::merge::resolve(&dir, &path, i, seen, side).await?,
        None => git::merge::resolve_file(&dir, &path, side).await?,
    }
    Ok(())
}

/// Whether `url` may be opened: a web address (http or https with a host),
/// never `file:`, `javascript:` or another app's scheme.
fn link_allowed(url: &str) -> bool {
    tauri::Url::parse(url)
        .map(|u| matches!(u.scheme(), "http" | "https") && u.host().is_some())
        .unwrap_or(false)
}

/// Opens a web link (a pull request, a release page, an address the Browser
/// panel will not frame) in the default browser.
#[tauri::command]
pub fn open_link(app: tauri::AppHandle, url: String) -> Result<(), ApiError> {
    use tauri_plugin_opener::OpenerExt;
    if !link_allowed(&url) {
        return Err(ApiError::new(
            "command.bad_link",
            "only http and https links open",
        ));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| ApiError::new("unknown", e.to_string()))
}

/// The project file `path` of the target, refusing files outside it or in a
/// CLI's private folders.
fn project_file(
    r: &Ready,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    path: &str,
) -> Result<PathBuf, ApiError> {
    let (dir, extra) = project_folder(r, session_id, project_id)?;
    Ok(files::resolve(&dir, path, &home_dir(), &extra)?)
}

/// A session's or project's folder, and the private folders `files` must
/// refuse besides the CLIs' own: Nexum's data folder and every account's.
fn project_folder(
    r: &Ready,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
) -> Result<(PathBuf, Vec<PathBuf>), ApiError> {
    let dir = git_dir(r, session_id, project_id)?;
    let mut extra = vec![r.data_dir.clone()];
    extra.extend(
        accounts::list(&r.db)?
            .into_iter()
            .filter_map(|a| a.config_dir),
    );
    Ok((dir, extra))
}

/// Lines containing `query` in a session's or project's files (not in private
/// ones); None when the folder isn't a repository.
#[tauri::command]
pub async fn search_project(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    query: String,
) -> Result<Option<Vec<git::Match>>, ApiError> {
    let (dir, extra) = project_folder(state.ready()?, session_id, project_id)?;
    if query.trim().is_empty() {
        return Ok(Some(Vec::new()));
    }
    let home = home_dir();
    if files::is_private(&dir, &home, &extra) {
        return Ok(Some(Vec::new()));
    }
    // git never opens a CLI's folder; the filter below is a second guard (rule 2).
    let exclude = files::private_within(&dir, &home, &extra);
    let Some(found) = git::grep(&dir, &query, &exclude).await? else {
        return Ok(None);
    };
    let mut private = std::collections::HashMap::new();
    Ok(Some(
        found
            .into_iter()
            .filter(|m| {
                !*private
                    .entry(m.path.clone())
                    .or_insert_with(|| files::is_private(&dir.join(&m.path), &home, &extra))
            })
            .collect(),
    ))
}

/// One of a session's or project's files as text, for the right panel's preview.
#[tauri::command]
pub fn files_read(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    path: String,
) -> Result<String, ApiError> {
    let (dir, extra) = project_folder(state.ready()?, session_id, project_id)?;
    Ok(files::read_text(&dir, &path, &home_dir(), &extra)?)
}

/// Opens one of a session's or project's files in the OS default app.
#[tauri::command]
pub fn open_project_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    path: String,
) -> Result<(), ApiError> {
    use tauri_plugin_opener::OpenerExt;
    let file = project_file(state.ready()?, session_id, project_id, &path)?;
    app.opener()
        .open_path(file.to_string_lossy(), None::<&str>)
        .map_err(|e| ApiError::new("unknown", e.to_string()))
}

/// The ponytail band of a Claude chat, from ponytail's own ledger; `None` when
/// ponytail never ran in it, it has no CLI session yet, or the band is hidden.
#[tauri::command]
pub fn ponytail_band(
    state: State<'_, AppState>,
    session_id: Uuid,
) -> Result<Option<crate::ponytail::Band>, ApiError> {
    let r = state.ready()?;
    let session = sessions::get(&r.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
    let Some(cli) = session
        .cli_session_id
        .filter(|_| session.client == ClientKind::Claude)
    else {
        return Ok(None);
    };
    let home = home_dir();
    let dir = shared::account_dir(account(r, session.account_id)?.config_dir.as_deref(), &home);
    Ok(crate::ponytail::read(
        &crate::ponytail::ledger_dir(&home),
        &dir,
        &cli,
    ))
}

/// Opens ponytail's board (every task of every project) in the default browser app.
#[tauri::command]
pub fn ponytail_board(app: tauri::AppHandle) -> Result<(), ApiError> {
    use tauri_plugin_opener::OpenerExt;
    let file = crate::ponytail::ledger_dir(&home_dir()).join("board.html");
    app.opener()
        .open_path(file.to_string_lossy(), None::<&str>)
        .map_err(|e| ApiError::new("unknown", e.to_string()))
}

/// One recorded edit of a reply, for `chat_undo`.
#[derive(serde::Deserialize)]
pub struct UndoDiff {
    path: String,
    unified: String,
}

/// Puts back the files a reply changed, as they were before it. The CLI
/// reports absolute paths; each must be a file inside the chat's folder that
/// is not private, and nothing is written unless every file still matches.
#[tauri::command]
pub fn chat_undo(
    state: State<'_, AppState>,
    session_id: Uuid,
    diffs: Vec<UndoDiff>,
) -> Result<(), ApiError> {
    let r = state.ready()?;
    let (dir, extra) = project_folder(r, Some(session_id), None)?;
    let root = dir.canonicalize().map_err(|_| files::FileError::Outside)?;
    let home = home_dir();
    let mut checked = Vec::new();
    for d in diffs {
        // Canonical on both sides, so a folder behind a link (macOS /var) still matches.
        let full = std::path::Path::new(&d.path)
            .canonicalize()
            .map_err(|_| files::FileError::Outside)?;
        let rel = full
            .strip_prefix(&root)
            .map_err(|_| files::FileError::Outside)?;
        let path = files::resolve(&dir, &rel.to_string_lossy(), &home, &extra)?;
        checked.push((path, d.unified));
    }
    crate::undo::undo(&checked).map_err(|e| match e {
        crate::undo::UndoError::Changed(name) => ApiError::new("undo.changed", name),
        e => ApiError::new("unknown", e.to_string()),
    })
}

/// Marks a conflicted file resolved as it is now.
#[tauri::command]
pub async fn conflict_mark_resolved(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    path: String,
) -> Result<(), ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    Ok(git::merge::mark_resolved(&dir, &path).await?)
}

/// Brings a file's conflicts back.
#[tauri::command]
pub async fn conflict_restart(
    state: State<'_, AppState>,
    session_id: Option<Uuid>,
    project_id: Option<Uuid>,
    path: String,
) -> Result<(), ApiError> {
    let dir = git_dir(state.ready()?, session_id, project_id)?;
    Ok(git::merge::restart(&dir, &path).await?)
}

/// Makes a project's folder a git repository.
#[tauri::command]
pub async fn git_init(state: State<'_, AppState>, project_id: Uuid) -> Result<(), ApiError> {
    let dir = project_dir(state.ready()?, project_id)?;
    Ok(git::init(&dir).await?)
}

/// A project's saved commands.
#[tauri::command]
pub fn commands_list(
    state: State<'_, AppState>,
    project_id: Uuid,
) -> Result<Vec<SavedCommand>, ApiError> {
    Ok(saved::list(&state.ready()?.db, project_id)?)
}

/// Saves a command line in a project.
#[tauri::command]
pub fn commands_add(
    state: State<'_, AppState>,
    project_id: Uuid,
    command: String,
) -> Result<SavedCommand, ApiError> {
    let command = command.trim();
    if command.is_empty() {
        return Err(ApiError::new("command.empty", "empty command"));
    }
    Ok(saved::add(&state.ready()?.db, project_id, command)?)
}

/// Forgets a saved command.
#[tauri::command]
pub fn commands_remove(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    Ok(saved::remove(&state.ready()?.db, id)?)
}

/// Runs a saved command through the user's shell, in its project's folder.
#[tauri::command]
pub fn commands_run(
    state: State<'_, AppState>,
    pty: State<'_, PtyService>,
    id: Uuid,
    cols: u16,
    rows: u16,
    on_output: Channel<PtyMessage>,
) -> Result<String, ApiError> {
    let ready = state.ready()?;
    let c = saved::get(&ready.db, id)?.ok_or(ServiceError::NotFound(id))?;
    let shell = default_shell();
    open_pty(
        &pty,
        &shell,
        &command_args(&shell, &c.command, &std::env::temp_dir())
            .map_err(|e| ApiError::new("storage.io", e))?,
        &[],
        &project_dir(ready, c.project_id)?,
        cols,
        rows,
        on_output,
        None,
    )
}

/// A project's saved split-grid layout, if any.
#[tauri::command]
pub fn layouts_get(
    state: State<'_, AppState>,
    project_id: Uuid,
) -> Result<Option<Layout>, ApiError> {
    Ok(layouts::get(&state.ready()?.db, project_id)?)
}

/// Saves a project's split-grid layout.
#[tauri::command]
pub fn layouts_save(state: State<'_, AppState>, layout: Layout) -> Result<(), ApiError> {
    Ok(layouts::save(&state.ready()?.db, &layout)?)
}

/// Changes a session's model, effort and permission mode (stops a running CLI;
/// the next message resumes with the new options).
#[tauri::command]
pub async fn sessions_set_options(
    state: State<'_, AppState>,
    id: Uuid,
    model: Option<String>,
    effort: Option<String>,
    permission_mode: Option<String>,
) -> Result<(), ApiError> {
    Ok(state
        .ready()?
        .sessions
        .set_options(id, model, effort, permission_mode)
        .await?)
}

/// The account's most recent usage reading, if any.
#[tauri::command]
pub fn usage_latest(
    state: State<'_, AppState>,
    account_id: Uuid,
) -> Result<Option<UsageSnapshot>, ApiError> {
    Ok(usage::latest(&state.ready()?.db, account_id)?)
}

/// Every account's last week of readings and its turn cost since `since` (ms).
#[tauri::command]
pub fn usage_history(
    state: State<'_, AppState>,
    since: i64,
) -> Result<Vec<AccountUsage>, ApiError> {
    Ok(usage::history(&state.ready()?.db, since)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_db;

    #[test]
    fn links_open_for_web_addresses_only() {
        assert!(link_allowed("https://github.com/a/b/pull/1"));
        assert!(link_allowed("http://localhost:5173/"));
        assert!(link_allowed("http://127.0.0.1:3000"));
        assert!(link_allowed("http://[::1]:6006/"));
        // The Browser panel sends every address it won't frame to the system browser.
        assert!(link_allowed("http://example.com"));
        assert!(link_allowed("HTTPS://example.com"));
        assert!(!link_allowed("file:///etc/passwd"));
        assert!(!link_allowed("javascript:alert(1)"));
        assert!(!link_allowed("data:text/html,hi"));
        assert!(!link_allowed("tauri://localhost/"));
        assert!(!link_allowed("smb://host/share"));
    }

    #[test]
    fn errors_serialize_with_code() {
        let e = ApiError::from(StorageError::WrongKey);
        let json = serde_json::to_value(&e).unwrap();
        assert_eq!(json["code"], "storage.wrong_key");
        assert!(json["message"].is_string());
    }

    #[test]
    fn accounts_add_default_has_no_dir() {
        let (d, db) = test_db();
        let a = add_account(&db, d.path(), ClientKind::Claude, "Work", "#d97757", true).unwrap();
        assert_eq!(a.config_dir, None);
        assert!(!d.path().join("accounts").exists());
    }

    #[test]
    fn accounts_add_creates_folder() {
        let (d, db) = test_db();
        let a = add_account(
            &db,
            d.path(),
            ClientKind::Claude,
            "Personal",
            "#a78bfa",
            false,
        )
        .unwrap();
        let dir = a.config_dir.expect("own folder");
        assert!(dir.is_dir());
        assert!(dir.starts_with(d.path().join("accounts")));
        assert_eq!(
            accounts::list(&db).unwrap(),
            vec![Account {
                config_dir: Some(dir),
                ..a
            }]
        );
    }

    #[test]
    fn every_error_code_has_en_and_es_text() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/i18n");
        for lang in ["en", "es"] {
            let text = std::fs::read_to_string(root.join(format!("{lang}.json"))).unwrap();
            let json: serde_json::Value = serde_json::from_str(&text).unwrap();
            for code in ERROR_CODES {
                let mut node = &json["errors"];
                for part in code.split('.') {
                    node = &node[part];
                }
                assert!(
                    node.as_str().is_some_and(|s| !s.is_empty()),
                    "{lang}: errors.{code} missing"
                );
            }
        }
    }
}
