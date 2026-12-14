//! Runs the live CLI process behind each stored session: persists every
//! event, applies "always allow" rules, records usage, and restarts the CLI
//! with `--resume` when a message is sent to a session that has no process.

use super::{Session, SessionStatus, messages, rules};
use crate::adapters::{
    AdapterError, AgentAdapter, AgentSession, ClientKind, SpawnOptions, Spawned,
};
use crate::events::{AgentEvent, PermissionDecision};
use crate::git::{self, worktree};
use crate::storage::{Db, StorageError};
use crate::tasks::{NewTask, Stopped, TaskKind, Tasks};
use crate::{accounts, projects, sessions, usage};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use uuid::Uuid;

/// Receives a session's live events (the UI's channel).
pub type EventSink = Arc<dyn Fn(&AgentEvent) + Send + Sync>;

/// Builds the adapter for a client. Tests inject one pointed at `fake_cli`.
pub type AdapterFactory =
    Arc<dyn Fn(ClientKind) -> Result<Box<dyn AgentAdapter>, AdapterError> + Send + Sync>;

/// Errors of the session service. `code()` is what the UI translates.
#[derive(Debug, thiserror::Error)]
pub enum ServiceError {
    #[error("no session {0}")]
    NotFound(Uuid),
    #[error(transparent)]
    Adapter(#[from] AdapterError),
    #[error(transparent)]
    Storage(#[from] StorageError),
    #[error("session {0} is open in the CLI view")]
    InCliView(Uuid),
    #[error(transparent)]
    Git(#[from] crate::git::GitError),
    #[error("session {0} is running")]
    Busy(Uuid),
    /// Already answered (from another window or the phone) or never asked.
    #[error("no pending request {0}")]
    NotPending(String),
    /// A one-shot run ended by Stop in Background tasks.
    #[error("stopped")]
    Stopped,
}

impl From<Stopped> for ServiceError {
    fn from(_: Stopped) -> Self {
        Self::Stopped
    }
}

/// The error code of an adapter failure.
fn adapter_code(e: &AdapterError) -> &'static str {
    match e {
        AdapterError::CliNotFound(_) => "cli.missing",
        _ => "cli.failed",
    }
}

impl ServiceError {
    /// Stable code for the frontend's translated error text.
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound(_) => "session.not_found",
            Self::InCliView(_) => "session.in_cli_view",
            Self::Adapter(e) => adapter_code(e),
            Self::Storage(e) => e.code(),
            Self::Git(e) => e.code(),
            Self::Busy(_) => "session.busy",
            Self::NotPending(_) => "session.already_answered",
            Self::Stopped => "task.stopped",
        }
    }
}

/// Every live event, tagged with its session, for observers (phone control).
pub type EventFeed = tokio::sync::broadcast::Sender<(Uuid, AgentEvent)>;

/// One session's live state, shared between calls and its event pumps.
struct Live {
    /// The session these events belong to.
    id: Uuid,
    /// Observers of every session's events.
    feed: EventFeed,
    /// The running CLI, if any. Locked per session, so a slow CLI never
    /// blocks another session.
    process: tokio::sync::Mutex<Option<Box<dyn AgentSession>>>,
    /// Where events go; replaced on every `send` (the UI passes a new channel).
    sink: StdMutex<Option<EventSink>>,
    /// Permission requests waiting for an answer: request id -> (tool, input).
    pending: StdMutex<HashMap<String, (String, Value)>>,
    /// Bumped by every stop and every new process. A pump whose generation is
    /// not current belongs to an old process: it may still store history,
    /// but never changes the status, the sink or the process.
    generation: AtomicU64,
    /// Messages sent whose turn has not ended yet.
    turns: AtomicUsize,
    /// The event pumps still running, so shutdown can wait for their last writes.
    pumps: StdMutex<Vec<tokio::task::JoinHandle<()>>>,
}

impl Live {
    /// A fresh live state for session `id`.
    fn new(id: Uuid, feed: EventFeed) -> Self {
        Self {
            id,
            feed,
            process: Default::default(),
            sink: Default::default(),
            pending: Default::default(),
            generation: Default::default(),
            turns: Default::default(),
            pumps: Default::default(),
        }
    }

    /// Sends `e` to the current sink, if any, and to the observers.
    fn emit(&self, e: &AgentEvent) {
        if let Some(sink) = self.sink.lock().unwrap().clone() {
            sink(e);
        }
        // No observer is fine: the send only fails when nobody listens.
        let _ = self.feed.send((self.id, e.clone()));
    }

    /// Starts a new generation and returns it.
    fn next_generation(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }
}

/// What the frontend needs to run a session in the CLI view's terminal.
#[derive(Debug, Clone)]
pub struct CliLaunch {
    pub spec: crate::accounts::claude::LaunchSpec,
    pub cwd: PathBuf,
    /// Names this opening of the view, so a late exit of an older one can't close it.
    pub token: u64,
}

/// The instruction for "Write with Claude"; the changes arrive on stdin.
pub const COMMIT_PROMPT: &str = "Write a git commit message for the changes on stdin. Use the Conventional Commits format: a subject line of at most 72 characters, a blank line, then a short body if useful. Reply with the message only.";

/// The one-shot prompt for "Continue here"; the conversation comes on stdin.
pub const SUMMARY_PROMPT: &str = "The conversation on stdin happened on another computer. Summarize it so the work can continue in a new conversation: the goal, what was decided, what was done (files and commands), and what is left. Be concise and concrete. Reply with the summary only.";

/// Starts the first message of a continued session.
pub const CONTEXT_PREFIX: &str = "Context from a conversation on another device:";

/// The one-shot prompt for "Hand off"; the conversation comes on stdin.
pub const HAND_OFF_PROMPT: &str = "The conversation on stdin happened with another account. Summarize it so the work can continue in a new conversation: the goal, what was decided, what was done (files and commands), and what is left. Be concise and concrete. Reply with the summary only.";

/// Starts the first message of a handed-off session.
pub const HAND_OFF_PREFIX: &str = "Context from a conversation on another account:";

/// The one-shot prompt for a side chat's "Ask about this chat"; the main chat comes on stdin.
pub const SIDE_PROMPT: &str = "The conversation on stdin is the main chat the user is working in. Summarize it so a side conversation can answer questions about it: the goal, what was decided, what was done (files and commands), and where it stands. Be concise and concrete. Reply with the summary only.";

/// Starts the "Ask about this chat" text in a side chat's composer.
pub const SIDE_PREFIX: &str = "Context from the main chat:";

/// The permission mode a side chat starts in: read only, so it can't edit
/// files beside its main chat. Both Claude and OpenCode call it `plan`.
const SIDE_MODE: &str = "plan";

/// Most recent history characters sent for a summary.
// shortcut: a very long chat keeps only its tail; summarize in chunks if users miss early context.
const HISTORY_MAX: usize = 200_000;

/// A stored history as plain "User:" / "Assistant:" text for the summary.
/// Tool calls are named only: their inputs and outputs would crowd it out.
fn history_text(msgs: &[messages::StoredMessage]) -> String {
    let mut out = String::new();
    let mut last = "";
    for m in msgs {
        let (who, text) = match &m.event {
            AgentEvent::UserMessage { text, .. } => ("User", text.clone()),
            AgentEvent::TextDelta { text } => ("Assistant", text.clone()),
            AgentEvent::ToolCall { name, .. } => ("Assistant", format!("\n[used {name}]\n")),
            _ => continue,
        };
        if who != last {
            out.push_str(&format!("\n\n{who}: "));
            last = who;
        }
        out.push_str(&text);
    }
    let out = out.trim();
    // Cut on a char boundary so the tail stays valid UTF-8.
    let start = out.len().saturating_sub(HISTORY_MAX);
    let start = (start..=out.len())
        .find(|&i| out.is_char_boundary(i))
        .unwrap_or(0);
    out[start..].to_string()
}

/// Owns every live CLI process.
pub struct SessionService {
    db: Arc<Db>,
    adapters: AdapterFactory,
    live: StdMutex<HashMap<Uuid, Arc<Live>>>,
    /// Sessions whose CLI view is open. In memory only: after a restart no
    /// terminal is running, so nothing may stay blocked.
    in_cli: StdMutex<HashMap<Uuid, u64>>,
    /// The last CLI-view token handed out.
    cli_tokens: AtomicU64,
    /// Every live event, for observers.
    feed: EventFeed,
    /// The one-shot runs (and the limits reading) for Background tasks.
    pub tasks: Tasks,
}

impl SessionService {
    /// A service over `db` that builds adapters with `adapters`.
    pub fn new(db: Arc<Db>, adapters: AdapterFactory) -> Self {
        Self {
            db,
            adapters,
            live: StdMutex::new(HashMap::new()),
            in_cli: StdMutex::new(HashMap::new()),
            cli_tokens: AtomicU64::new(0),
            // A slow observer loses old events (and resyncs), never blocks a session.
            feed: tokio::sync::broadcast::channel(1024).0,
            tasks: Tasks::default(),
        }
    }

    /// Every live event of every session from now on.
    pub fn subscribe(&self) -> tokio::sync::broadcast::Receiver<(Uuid, AgentEvent)> {
        self.feed.subscribe()
    }

    /// Whether session `id` has permission requests waiting for an answer.
    pub fn waiting(&self, id: Uuid) -> bool {
        self.live
            .lock()
            .unwrap()
            .get(&id)
            .is_some_and(|l| !l.pending.lock().unwrap().is_empty())
    }

    /// The live state of a session, created on first use.
    fn live(&self, id: Uuid) -> Arc<Live> {
        self.live
            .lock()
            .unwrap()
            .entry(id)
            .or_insert_with(|| Arc::new(Live::new(id, self.feed.clone())))
            .clone()
    }

    /// Creates a session. With `use_worktree`, it first gets its own git
    /// worktree at `<data_dir>/worktrees/<id>` on a new `nexum/` branch;
    /// if anything fails, nothing is left behind.
    ///
    /// A side chat (`parent_session_id` set) works in its main chat's folder
    /// (its worktree, if any, never one of its own) and starts in Plan mode
    /// unless another mode was picked.
    pub async fn create(
        &self,
        mut new: sessions::NewSession,
        data_dir: &Path,
    ) -> Result<Session, ServiceError> {
        if let Some(parent) = new.parent_session_id {
            let main = sessions::get(&self.db, parent)?.ok_or(ServiceError::NotFound(parent))?;
            new.project_id = main.project_id;
            new.worktree_path = main.worktree_path;
            new.branch = main.branch;
            new.use_worktree = false;
            new.permission_mode = new.permission_mode.or(Some(SIDE_MODE.into()));
        }
        if !new.use_worktree {
            return Ok(sessions::create(&self.db, new)?);
        }
        let repo = projects::get(&self.db, new.project_id)?
            .and_then(|p| p.path)
            .ok_or(ServiceError::NotFound(new.project_id))?;
        let path = data_dir.join("worktrees").join(Uuid::now_v7().to_string());
        std::fs::create_dir_all(data_dir.join("worktrees")).map_err(StorageError::from)?;
        // Listed once, so the name check needs no git call per candidate.
        let taken: std::collections::HashSet<String> = git::run(
            &repo,
            &[
                "for-each-ref",
                "--format=%(refname:short)",
                "refs/heads/nexum/",
            ],
            git::READ_TIMEOUT,
        )
        .await?
        .lines()
        .map(str::to_string)
        .collect();
        let branch = worktree::branch_name(&new.title, |b| taken.contains(b));
        // A project in a subfolder of its repository works in the same
        // subfolder of the worktree, not at the checkout's root.
        let prefix = git::run(&repo, &["rev-parse", "--show-prefix"], git::READ_TIMEOUT).await?;
        worktree::add(&repo, &path, &branch).await?;
        let prefix = prefix.trim().trim_end_matches('/');
        new.worktree_path = Some(if prefix.is_empty() {
            path.clone()
        } else {
            path.join(prefix)
        });
        new.branch = Some(branch.clone());
        match sessions::create(&self.db, new) {
            Ok(session) => Ok(session),
            Err(e) => {
                let _ = worktree::remove(&repo, &path, &branch).await;
                Err(e.into())
            }
        }
    }

    /// Asks the session's CLI, in a separate one-shot run on the same
    /// account and folder, for a commit message for the folder's changes.
    pub async fn write_commit_message(&self, session_id: Uuid) -> Result<String, ServiceError> {
        let session =
            sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        let account = accounts::get(&self.db, session.account_id)?
            .ok_or(ServiceError::NotFound(session.account_id))?;
        let dir = self.work_dir(&session)?;
        let diff = git::diff_for_message(&dir).await?;
        if diff.is_empty() {
            return Err(git::GitError::NoChanges.into());
        }
        let adapter = (self.adapters)(session.client)?;
        let task = NewTask {
            kind: TaskKind::CommitMessage,
            session_id: Some(session_id),
            project_id: Some(session.project_id),
            account_id: Some(account.id),
        };
        let who = account.to_ref();
        let run = adapter.one_shot(&who, &dir, COMMIT_PROMPT, &diff);
        self.one_shot(task, run).await
    }

    /// Runs a one-shot as a Background task: Stop there drops `run`, which
    /// kills the CLI's process tree (`process::output_within`).
    async fn one_shot(
        &self,
        task: NewTask,
        run: impl std::future::Future<Output = Result<String, AdapterError>>,
    ) -> Result<String, ServiceError> {
        let note = |e: &AdapterError| Some(adapter_code(e).to_string());
        Ok(self.tasks.run(task, run, note).await??)
    }

    /// "Continue here" for a session made on another device: a one-shot run
    /// of `account_id`'s CLI summarizes its history, then a new local session
    /// in the same project is created. Returns it with its first message
    /// (the summary under `CONTEXT_PREFIX`), which the UI puts in the composer.
    pub async fn continue_here(
        &self,
        session_id: Uuid,
        account_id: Uuid,
    ) -> Result<(Session, String), ServiceError> {
        self.summarize_into(session_id, account_id, false).await
    }

    /// "Hand off" to another account, on any CLI: like `continue_here`, but
    /// the new session keeps the old one's worktree and branch, and the old
    /// one records where it went. Refused mid-turn (the summary would miss
    /// the end); the old chat's idle CLI is ended so it can't hold the worktree.
    pub async fn hand_off(
        &self,
        session_id: Uuid,
        account_id: Uuid,
    ) -> Result<(Session, String), ServiceError> {
        let live = self.live(session_id);
        if live.turns.load(Ordering::SeqCst) > 0
            || self.in_cli.lock().unwrap().contains_key(&session_id)
        {
            return Err(ServiceError::Busy(session_id));
        }
        stop_live(&self.db, session_id, &live).await?;
        let (new, text) = self.summarize_into(session_id, account_id, true).await?;
        sessions::set_handed_to(&self.db, session_id, new.id)?;
        Ok((new, text))
    }

    /// "Ask about this chat": a one-shot run of `account_id`'s CLI (the side
    /// chat's, picked by the user) summarizes the main chat `session_id`.
    /// Returns the text for the side composer; no session is made.
    pub async fn side_context(
        &self,
        session_id: Uuid,
        account_id: Uuid,
    ) -> Result<String, ServiceError> {
        self.summarize(
            session_id,
            account_id,
            (TaskKind::SideContext, SIDE_PROMPT, SIDE_PREFIX),
        )
        .await
    }

    /// Summarizes `session_id`'s history with `account_id`'s CLI under `prompt`,
    /// and returns the summary below `prefix`; the run is listed as `kind`.
    async fn summarize(
        &self,
        session_id: Uuid,
        account_id: Uuid,
        (kind, prompt, prefix): (TaskKind, &str, &str),
    ) -> Result<String, ServiceError> {
        let old = sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        let account =
            accounts::get(&self.db, account_id)?.ok_or(ServiceError::NotFound(account_id))?;
        let dir = projects::get(&self.db, old.project_id)?
            .and_then(|p| p.path)
            .ok_or(ServiceError::NotFound(old.project_id))?;
        let history = history_text(&messages::list(&self.db, session_id)?);
        let adapter = (self.adapters)(account.client)?;
        let task = NewTask {
            kind,
            session_id: Some(session_id),
            project_id: Some(old.project_id),
            account_id: Some(account_id),
        };
        let who = account.to_ref();
        let run = adapter.one_shot(&who, &dir, prompt, &history);
        let summary = self.one_shot(task, run).await?;
        Ok(format!("{prefix}\n\n{}", summary.trim()))
    }

    /// Summarizes `session_id`'s history with `account_id`'s CLI and creates
    /// the session that continues it. `hand_off` picks the wording and keeps
    /// the worktree.
    async fn summarize_into(
        &self,
        session_id: Uuid,
        account_id: Uuid,
        hand_off: bool,
    ) -> Result<(Session, String), ServiceError> {
        let how = if hand_off {
            (TaskKind::HandOff, HAND_OFF_PROMPT, HAND_OFF_PREFIX)
        } else {
            (TaskKind::ContinueHere, SUMMARY_PROMPT, CONTEXT_PREFIX)
        };
        let text = self.summarize(session_id, account_id, how).await?;
        // Read after the summary: the worktree may have been deleted while it ran.
        let old = sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        let account =
            accounts::get(&self.db, account_id)?.ok_or(ServiceError::NotFound(account_id))?;
        let (worktree_path, branch) = if hand_off {
            (old.worktree_path, old.branch)
        } else {
            (None, None)
        };
        let session = sessions::create(
            &self.db,
            sessions::NewSession {
                project_id: old.project_id,
                account_id,
                client: account.client,
                title: old.title,
                model: None,
                worktree_path,
                branch,
                effort: None,
                permission_mode: None,
                use_worktree: false,
                parent_session_id: None,
            },
        )?;
        Ok((session, text))
    }

    /// Removes a session's worktree and branch, uncommitted work included.
    /// Refused while its CLI runs or its CLI view is open.
    pub async fn delete_worktree(&self, session_id: Uuid) -> Result<(), ServiceError> {
        let session =
            sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        let (Some(path), Some(branch)) = (&session.worktree_path, &session.branch) else {
            return Ok(());
        };
        // A handed-off chat shares its worktree: every chat in it must be idle.
        let sharers: Vec<Uuid> = sessions::list(&self.db, session.project_id)?
            .into_iter()
            .filter(|s| s.worktree_path.as_ref() == Some(path))
            .map(|s| s.id)
            .collect();
        let lives: Vec<_> = sharers.iter().map(|id| self.live(*id)).collect();
        // Held to the end, so no send can start a CLI in the folder meanwhile.
        let mut held = Vec::new();
        for (id, live) in sharers.iter().zip(&lives) {
            let process = live.process.lock().await;
            if process.is_some() || self.in_cli.lock().unwrap().contains_key(id) {
                return Err(ServiceError::Busy(*id));
            }
            held.push(process);
        }
        let repo = projects::get(&self.db, session.project_id)?
            .and_then(|p| p.path)
            .ok_or(ServiceError::NotFound(session.project_id))?;
        // The stored folder may be a subfolder of the checkout (see `create`).
        let root = match git::run(path, &["rev-parse", "--show-toplevel"], git::READ_TIMEOUT).await
        {
            Ok(top) => PathBuf::from(top.trim()),
            Err(_) => path.clone(),
        };
        worktree::remove(&repo, &root, branch).await?;
        for id in &sharers {
            sessions::clear_worktree(&self.db, *id)?;
            // A team lives as long as its worktree; its sessions stay as plain ones.
            if let Some((team, _)) = crate::teams::of_session(&self.db, *id)? {
                crate::teams::delete(&self.db, team.id)?;
            }
        }
        Ok(())
    }

    /// Sends `text` to a session, starting (or resuming) its CLI if needed.
    pub async fn send(
        &self,
        session_id: Uuid,
        text: &str,
        on_event: EventSink,
    ) -> Result<(), ServiceError> {
        self.send_with(session_id, text, Vec::new(), on_event).await
    }

    /// Like [`Self::send`], with attachments already saved in Nexum's data
    /// folder: they are stored on the user message and handed to the CLI.
    pub async fn send_with(
        &self,
        session_id: Uuid,
        text: &str,
        attachments: Vec<crate::attachments::AttachmentRef>,
        on_event: EventSink,
    ) -> Result<(), ServiceError> {
        self.deliver(session_id, text, attachments, None, on_event)
            .await
    }

    /// Like [`Self::send`], for a team hand-over: the stored message is
    /// marked with the role it came from (`None` = the owner).
    pub async fn send_from(
        &self,
        session_id: Uuid,
        text: &str,
        from: Option<crate::teams::Role>,
        on_event: EventSink,
    ) -> Result<(), ServiceError> {
        self.deliver(session_id, text, Vec::new(), from, on_event)
            .await
    }

    /// Stores and sends a user message. A team agent's very first message
    /// goes to its CLI with the role's brief before it; the chat shows only
    /// the message.
    async fn deliver(
        &self,
        session_id: Uuid,
        text: &str,
        attachments: Vec<crate::attachments::AttachmentRef>,
        from: Option<crate::teams::Role>,
        on_event: EventSink,
    ) -> Result<(), ServiceError> {
        let paths: Vec<PathBuf> = attachments.iter().filter_map(|a| a.path.clone()).collect();
        let session =
            sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        // The CLI view owns the conversation: two CLIs on one id would fork it.
        if self.in_cli.lock().unwrap().contains_key(&session_id) {
            return Err(ServiceError::InCliView(session_id));
        }
        let live = self.live(session_id);
        *live.sink.lock().unwrap() = Some(on_event);
        let mut process = live.process.lock().await;
        // Checked again: the CLI view may have opened while this send waited.
        if self.in_cli.lock().unwrap().contains_key(&session_id) {
            return Err(ServiceError::InCliView(session_id));
        }
        // A new CLI conversation starts here: the brief goes first. Decided from the
        // CLI's state, not stored messages, so a first start that failed still gets it.
        let first = process.is_none() && session.cli_session_id.is_none();
        let brief = match crate::teams::of_session(&self.db, session_id)? {
            Some((_, role)) if first => Some(role.brief()),
            _ => None,
        };
        let cli_text = brief.map_or_else(|| text.to_string(), |b| format!("{b}\n\n{text}"));
        let user = AgentEvent::UserMessage {
            text: text.into(),
            attachments,
            from,
        };
        messages::append(&self.db, session_id, "user", &user)?;
        live.emit(&user);
        sessions::set_status(&self.db, session_id, SessionStatus::Running)?;
        if let Some(p) = process.as_mut() {
            live.turns.fetch_add(1, Ordering::SeqCst);
            p.send_message(&cli_text, &paths).await?;
            return Ok(());
        }
        // A new process: any pump still draining an old one is now stale.
        let generation = live.next_generation();
        live.turns.store(1, Ordering::SeqCst);
        let root = self.work_dir(&session)?;
        let (proc_, rx, early) = match self.start(&session, &live, &cli_text, &paths).await {
            Ok(v) => v,
            Err(e) => {
                live.turns.store(0, Ordering::SeqCst);
                sessions::set_status(&self.db, session_id, SessionStatus::Error)?;
                return Err(e);
            }
        };
        *process = Some(proc_);
        let pump = Pump {
            db: self.db.clone(),
            session,
            live: live.clone(),
            generation,
            root,
            text: String::new(),
        };
        let handle = tokio::spawn(pump.run(rx, early));
        let mut pumps = live.pumps.lock().unwrap();
        pumps.retain(|h| !h.is_finished());
        pumps.push(handle);
        Ok(())
    }

    /// Starts the CLI and sends the first message. When resuming, watches the
    /// first events: if the CLI no longer has the conversation, stores its
    /// error, forgets the stale id and starts a new conversation instead.
    /// Returns the process, its event stream and events already read.
    async fn start(
        &self,
        session: &Session,
        live: &Live,
        text: &str,
        paths: &[PathBuf],
    ) -> Result<Started, ServiceError> {
        // A fork's first start resumes its source conversation as a copy.
        let fork_from = match session.cli_session_id {
            Some(_) => None,
            None => sessions::fork_from(&self.db, session.id)?,
        };
        let resume = session.cli_session_id.clone().or(fork_from.clone());
        let mut spawned = self
            .spawn(session, resume.clone(), fork_from.is_some())
            .await?;
        spawned.session.send_message(text, paths).await?;
        let mut early = Vec::new();
        if resume.is_none() {
            return Ok((spawned.session, spawned.events, early));
        }
        loop {
            let next = tokio::time::timeout(RESUME_CHECK, spawned.events.recv()).await;
            let Ok(Some(e)) = next else { break }; // quiet or ended: let the pump see the rest
            if let AgentEvent::Error { message } = &e
                && message.contains(MISSING_CONVERSATION)
            {
                let _ = spawned.session.shutdown().await;
                messages::append(&self.db, session.id, "system", &e)?;
                live.emit(&e);
                sessions::set_cli_session_id(&self.db, session.id, None)?;
                sessions::set_fork_from(&self.db, session.id, None)?;
                let mut fresh = self.spawn(session, None, false).await?;
                fresh.session.send_message(text, paths).await?;
                return Ok((fresh.session, fresh.events, Vec::new()));
            }
            let started = matches!(e, AgentEvent::SessionStarted { .. });
            early.push(e);
            if started {
                break;
            }
        }
        Ok((spawned.session, spawned.events, early))
    }

    /// Launches the session's CLI, resuming `resume` if given (as a new
    /// copy of it with `fork`).
    async fn spawn(
        &self,
        session: &Session,
        resume: Option<String>,
        fork: bool,
    ) -> Result<Spawned, ServiceError> {
        let account = accounts::get(&self.db, session.account_id)?
            .ok_or(ServiceError::NotFound(session.account_id))?;
        let dir = self.work_dir(session)?;
        let options = SpawnOptions {
            model: session.model.clone(),
            resume,
            fork,
            effort: session.effort.clone(),
            permission_mode: session.permission_mode.clone(),
            ..Default::default()
        };
        let adapter = (self.adapters)(session.client)?;
        Ok(adapter.spawn(&account.to_ref(), &dir, options).await?)
    }

    /// The folder a session's CLI runs in: its worktree, else the project.
    pub fn work_dir(&self, session: &Session) -> Result<PathBuf, ServiceError> {
        if let Some(w) = &session.worktree_path {
            return Ok(w.clone());
        }
        // A project synced from another device has no folder here yet.
        projects::get(&self.db, session.project_id)?
            .and_then(|p| p.path)
            .ok_or(ServiceError::NotFound(session.project_id))
    }

    /// Answers a pending permission request; `AlwaysAllow` also stores a rule.
    /// Only requests the CLI actually made can be answered.
    pub async fn answer_permission(
        &self,
        session_id: Uuid,
        request_id: &str,
        decision: PermissionDecision,
    ) -> Result<(), ServiceError> {
        let session =
            sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        let live = self.live(session_id);
        let (tool, input) = live
            .pending
            .lock()
            .unwrap()
            .remove(request_id)
            .ok_or_else(|| ServiceError::NotPending(request_id.to_string()))?;
        if decision == PermissionDecision::AlwaysAllow {
            rules::add(
                &self.db,
                session.project_id,
                session.client,
                &tool,
                &rules::pattern_for(&tool, &input),
            )?;
        }
        let mut process = live.process.lock().await;
        let p = process.as_mut().ok_or(ServiceError::NotFound(session_id))?;
        p.answer_permission(request_id, decision).await?;
        let answered = AgentEvent::PermissionAnswered {
            id: request_id.into(),
            decision,
            automatic: false,
        };
        messages::append(&self.db, session_id, "user", &answered)?;
        live.emit(&answered);
        Ok(())
    }

    /// Hands the session to the CLI view: stops the chat's process, makes
    /// sure the conversation has an id the chat can resume later, records
    /// the switch in the history and returns the command for the terminal.
    pub async fn open_cli(&self, session_id: Uuid) -> Result<CliLaunch, ServiceError> {
        let session =
            sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        let account = accounts::get(&self.db, session.account_id)?
            .ok_or(ServiceError::NotFound(session.account_id))?;
        let cwd = self.work_dir(&session)?;
        let new_id = match session.cli_session_id {
            Some(_) => None,
            None => Some(Uuid::now_v7().to_string()),
        };
        let fork_from = match session.cli_session_id {
            Some(_) => None,
            None => sessions::fork_from(&self.db, session_id)?,
        };
        let options = SpawnOptions {
            model: session.model.clone(),
            fork: fork_from.is_some(),
            resume: session.cli_session_id.clone().or(fork_from),
            effort: session.effort.clone(),
            permission_mode: session.permission_mode.clone(),
            ..Default::default()
        };
        // Built before anything changes, so a missing CLI leaves the chat as it was.
        let spec = (self.adapters)(session.client)?.interactive(
            &account.to_ref(),
            &options,
            new_id.as_deref(),
        )?;
        // Locked before the chat stops, so no send can start a chat CLI in between.
        let token = self.cli_tokens.fetch_add(1, Ordering::SeqCst) + 1;
        self.in_cli.lock().unwrap().insert(session_id, token);
        let live = self.live(session_id);
        let switched: Result<(), ServiceError> = async {
            stop_live(&self.db, session_id, &live).await?;
            if let Some(id) = &new_id {
                sessions::set_cli_session_id(&self.db, session_id, Some(id))?;
            }
            sessions::set_mode(&self.db, session_id, sessions::SessionMode::Cli)?;
            let e = AgentEvent::CliView;
            messages::append(&self.db, session_id, "system", &e)?;
            live.emit(&e);
            Ok(())
        }
        .await;
        if let Err(e) = switched {
            self.close_cli(session_id, Some(token)).await?;
            return Err(e);
        }
        Ok(CliLaunch { spec, cwd, token })
    }

    /// The CLI view closed (its terminal exited or the user switched back):
    /// the chat may send again, resuming the same conversation. With a token,
    /// only that opening of the view is closed; a newer one stays open.
    pub async fn close_cli(
        &self,
        session_id: Uuid,
        token: Option<u64>,
    ) -> Result<(), ServiceError> {
        sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        {
            let mut open = self.in_cli.lock().unwrap();
            if token.is_some() && open.get(&session_id).copied() != token {
                return Ok(());
            }
            open.remove(&session_id);
        }
        sessions::set_mode(&self.db, session_id, sessions::SessionMode::Chat)?;
        Ok(())
    }

    /// "Fork": a new chat in the same project, account, options and folder
    /// (a shared worktree, like a hand-off), titled "<title> (fork)", with
    /// the stored messages copied so its transcript shows. A Claude chat
    /// with a CLI conversation resumes it with `--fork-session` on the first
    /// send; any other chat starts a fresh conversation (the UI briefs it).
    pub async fn fork(&self, session_id: Uuid) -> Result<Session, ServiceError> {
        let old = sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        let new = sessions::create(
            &self.db,
            sessions::NewSession {
                project_id: old.project_id,
                account_id: old.account_id,
                client: old.client,
                title: format!("{} (fork)", old.title),
                model: old.model,
                worktree_path: old.worktree_path,
                branch: old.branch,
                effort: old.effort,
                permission_mode: old.permission_mode,
                use_worktree: false,
                parent_session_id: None,
            },
        )?;
        let copied = messages::copy(&self.db, session_id, new.id).and_then(|_| {
            match (old.client, &old.cli_session_id) {
                (ClientKind::Claude, Some(cli)) => {
                    sessions::set_fork_from(&self.db, new.id, Some(cli))
                }
                _ => Ok(()),
            }
        });
        if let Err(e) = copied {
            let _ = sessions::delete(&self.db, new.id);
            return Err(e.into());
        }
        sessions::get(&self.db, new.id)?.ok_or(ServiceError::NotFound(new.id))
    }

    /// Deletes a chat: stops its CLI, optionally removes its worktree (only
    /// when no other chat shares it), then deletes the row, its messages and
    /// queued prompts, un-nests chats nested under it and tells sync.
    /// Refused while its CLI view is open.
    pub async fn delete(
        &self,
        session_id: Uuid,
        remove_worktree: bool,
    ) -> Result<(), ServiceError> {
        let session =
            sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        if self.in_cli.lock().unwrap().contains_key(&session_id) {
            return Err(ServiceError::InCliView(session_id));
        }
        stop_live(&self.db, session_id, &self.live(session_id)).await?;
        if remove_worktree && let Some(path) = &session.worktree_path {
            let shared = sessions::list(&self.db, session.project_id)?
                .iter()
                .any(|s| s.id != session_id && s.worktree_path.as_ref() == Some(path));
            if !shared {
                self.delete_worktree(session_id).await?;
            }
        }
        sessions::delete(&self.db, session_id)?;
        self.live.lock().unwrap().remove(&session_id);
        Ok(())
    }

    /// Ends a session's CLI process; the next message resumes it.
    pub async fn stop(&self, session_id: Uuid) -> Result<(), ServiceError> {
        sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        stop_live(&self.db, session_id, &self.live(session_id)).await
    }

    /// Changes the model, effort or permission mode. A running CLI is stopped,
    /// because these are start-up flags: the next message resumes the same
    /// conversation with the new ones.
    pub async fn set_options(
        &self,
        session_id: Uuid,
        model: Option<String>,
        effort: Option<String>,
        permission_mode: Option<String>,
    ) -> Result<(), ServiceError> {
        sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        let live = self.live(session_id);
        let running = live.process.lock().await.is_some();
        if running {
            stop_live(&self.db, session_id, &live).await?;
        }
        sessions::set_options(&self.db, session_id, model, effort, permission_mode)?;
        Ok(())
    }

    /// Ends every CLI process (app quit), in parallel, and waits until their
    /// events are stored.
    pub async fn shutdown_all(&self) {
        let all: Vec<(Uuid, Arc<Live>)> = self
            .live
            .lock()
            .unwrap()
            .iter()
            .map(|(k, v)| (*k, v.clone()))
            .collect();
        let mut tasks = tokio::task::JoinSet::new();
        for (id, live) in all {
            let db = self.db.clone();
            tasks.spawn(async move {
                let _ = stop_live(&db, id, &live).await;
                let pumps: Vec<_> = live.pumps.lock().unwrap().drain(..).collect();
                for pump in pumps {
                    // A pump ends at the process's exit; don't let one hang the quit.
                    let _ = tokio::time::timeout(PUMP_DRAIN, pump).await;
                }
            });
        }
        tasks.join_all().await;
    }
}

/// Stops one session's process: a new generation first, so its pump treats
/// the coming exit (and the turn end the interrupt causes) as stale.
async fn stop_live(db: &Db, id: Uuid, live: &Live) -> Result<(), ServiceError> {
    live.next_generation();
    live.turns.store(0, Ordering::SeqCst);
    live.pending.lock().unwrap().clear();
    sessions::set_status(db, id, SessionStatus::Stopped)?;
    let taken = live.process.lock().await.take();
    if let Some(mut p) = taken {
        p.shutdown().await?;
    }
    Ok(())
}

/// What `start` hands back: the process, its events, and events already read.
type Started = (
    Box<dyn AgentSession>,
    tokio::sync::mpsc::Receiver<AgentEvent>,
    Vec<AgentEvent>,
);

/// How long a resumed CLI gets to report whether it found the conversation.
const RESUME_CHECK: Duration = Duration::from_secs(30);

/// Claude's message when `--resume` names a conversation it does not have.
const MISSING_CONVERSATION: &str = "No conversation found";

/// Streamed text is stored once the CLI has been quiet this long, so a reply
/// survives Nexum being killed mid-turn.
const TEXT_FLUSH: Duration = Duration::from_millis(500);

/// How long quitting waits for a pump to store its last events.
const PUMP_DRAIN: Duration = Duration::from_secs(3);

/// Reads one process's events: stores, applies rules, forwards.
struct Pump {
    db: Arc<Db>,
    session: Session,
    live: Arc<Live>,
    generation: u64,
    /// The folder the session works in; "always allow" file rules stop at it.
    root: PathBuf,
    /// Streamed text not stored yet.
    text: String,
}

impl Pump {
    /// Handles `early` events, then every event until the process exits.
    async fn run(
        mut self,
        mut rx: tokio::sync::mpsc::Receiver<AgentEvent>,
        early: Vec<AgentEvent>,
    ) {
        for e in early {
            self.handle(e).await;
        }
        loop {
            match tokio::time::timeout(TEXT_FLUSH, rx.recv()).await {
                Ok(Some(e)) => {
                    if !self.handle(e).await {
                        break;
                    }
                }
                Ok(None) => break,
                Err(_) => self.flush_text(), // quiet: store what streamed so far
            }
        }
        self.flush_text();
    }

    /// Whether this pump's process is still the session's current one.
    fn current(&self) -> bool {
        self.live.generation.load(Ordering::SeqCst) == self.generation
    }

    /// Forwards `e` to the UI, unless this pump is stale.
    fn emit(&self, e: &AgentEvent) {
        if self.current() {
            self.live.emit(e);
        }
    }

    /// Stores the pending text as one `TextDelta` row.
    fn flush_text(&mut self) {
        if !self.text.is_empty() {
            let e = AgentEvent::TextDelta {
                text: std::mem::take(&mut self.text),
            };
            let _ = messages::append(&self.db, self.session.id, "assistant", &e);
        }
    }

    /// Stores and forwards one event. Returns false once the process exited.
    async fn handle(&mut self, e: AgentEvent) -> bool {
        let id = self.session.id;
        if let AgentEvent::TextDelta { text } = &e {
            self.text.push_str(text);
            self.emit(&e);
            return true;
        }
        self.flush_text();
        let store = |e: &AgentEvent, role: &str| {
            let _ = messages::append(&self.db, id, role, e);
        };
        match &e {
            AgentEvent::SessionStarted { cli_session_id, .. } => {
                let _ = sessions::set_cli_session_id(&self.db, id, Some(cli_session_id));
            }
            AgentEvent::PermissionRequest {
                id: req,
                tool,
                input,
            } if self.current() => {
                let allowed = rules::matches(
                    &self.db,
                    self.session.project_id,
                    self.session.client,
                    tool,
                    input,
                    &self.root,
                )
                .unwrap_or(false);
                if allowed {
                    if let Some(p) = self.live.process.lock().await.as_mut() {
                        let _ = p.answer_permission(req, PermissionDecision::Allow).await;
                    }
                    let answered = AgentEvent::PermissionAnswered {
                        id: req.clone(),
                        decision: PermissionDecision::Allow,
                        automatic: true,
                    };
                    // Emitted like any other request, so the live chat shows
                    // the same entries a reopened one does.
                    store(&e, "assistant");
                    self.emit(&e);
                    store(&answered, "system");
                    self.emit(&answered);
                    return true;
                }
                self.live
                    .pending
                    .lock()
                    .unwrap()
                    .insert(req.clone(), (tool.clone(), input.clone()));
            }
            AgentEvent::Usage(u) => {
                let _ = usage::record(&self.db, self.session.account_id, u, None, None);
            }
            AgentEvent::TurnEnd { .. } if self.current() => {
                // Idle only when every message sent has had its turn.
                // Only this pump decrements, so load-then-sub cannot go below zero.
                let left = match self.live.turns.load(Ordering::SeqCst) {
                    0 => 0,
                    _ => self.live.turns.fetch_sub(1, Ordering::SeqCst) - 1,
                };
                if left == 0 {
                    let _ = sessions::set_status(&self.db, id, SessionStatus::Idle);
                }
            }
            AgentEvent::Exited { .. } => {
                store(&e, "system");
                let mut process = self.live.process.lock().await;
                // Checked under the lock: a newer process may have started meanwhile.
                if self.current() {
                    let crashed = self.live.turns.swap(0, Ordering::SeqCst) > 0;
                    let status = if crashed {
                        SessionStatus::Error
                    } else {
                        SessionStatus::Stopped
                    };
                    let _ = sessions::set_status(&self.db, id, status);
                    process.take();
                    self.live.pending.lock().unwrap().clear();
                    drop(process);
                    self.live.emit(&e);
                } else if process.is_none() {
                    // Stopped by the user (stop or an option change): nothing newer
                    // runs, so the UI still needs to hear that the CLI is gone, or
                    // its open permission cards would stay clickable.
                    drop(process);
                    self.live.emit(&e);
                }
                return false;
            }
            _ => {}
        }
        store(&e, "assistant");
        self.emit(&e);
        true
    }
}
