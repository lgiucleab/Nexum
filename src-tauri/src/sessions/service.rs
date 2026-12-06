//! Runs the live CLI process behind each stored session: persists every
//! event, applies "always allow" rules, records usage, and restarts the CLI
//! with `--resume` when a message is sent to a session that has no process.

use super::{Session, SessionStatus, messages, rules};
use crate::adapters::{
    AdapterError, AgentAdapter, AgentSession, ClientKind, SpawnOptions, Spawned,
};
use crate::events::{AgentEvent, PermissionDecision};
use crate::storage::{Db, StorageError};
use crate::{accounts, projects, sessions, usage};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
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
}

impl ServiceError {
    /// Stable code for the frontend's translated error text.
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound(_) => "session.not_found",
            Self::Adapter(AdapterError::CliNotFound(_)) => "session.cli_missing",
            Self::Adapter(_) => "session.spawn_failed",
            Self::Storage(e) => e.code(),
        }
    }
}

/// One session's live state, shared between calls and its event pump.
#[derive(Default)]
struct Live {
    /// The running CLI, if any. Locked per session, so a slow CLI never
    /// blocks another session.
    process: tokio::sync::Mutex<Option<Box<dyn AgentSession>>>,
    /// Where events go; replaced on every `send` (the UI passes a new channel).
    sink: StdMutex<Option<EventSink>>,
    /// Permission requests waiting for an answer: request id -> (tool, input).
    pending: StdMutex<HashMap<String, (String, Value)>>,
    /// Bumped on every start, so a stale pump never touches a newer process.
    generation: AtomicU64,
}

impl Live {
    /// Sends `e` to the current sink, if any.
    fn emit(&self, e: &AgentEvent) {
        if let Some(sink) = self.sink.lock().unwrap().clone() {
            sink(e);
        }
    }
}

/// Owns every live CLI process.
pub struct SessionService {
    db: Arc<Db>,
    adapters: AdapterFactory,
    live: StdMutex<HashMap<Uuid, Arc<Live>>>,
}

impl SessionService {
    /// A service over `db` that builds adapters with `adapters`.
    pub fn new(db: Arc<Db>, adapters: AdapterFactory) -> Self {
        Self {
            db,
            adapters,
            live: StdMutex::new(HashMap::new()),
        }
    }

    /// The live state of a session, created on first use.
    fn live(&self, id: Uuid) -> Arc<Live> {
        self.live.lock().unwrap().entry(id).or_default().clone()
    }

    /// Sends `text` to a session, starting (or resuming) its CLI if needed.
    pub async fn send(
        &self,
        session_id: Uuid,
        text: &str,
        on_event: EventSink,
    ) -> Result<(), ServiceError> {
        let session =
            sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        let live = self.live(session_id);
        *live.sink.lock().unwrap() = Some(on_event);
        let mut process = live.process.lock().await;
        let user = AgentEvent::UserMessage { text: text.into() };
        messages::append(&self.db, session_id, "user", &user)?;
        live.emit(&user);
        sessions::set_status(&self.db, session_id, SessionStatus::Running)?;
        if let Some(p) = process.as_mut() {
            p.send_message(text, &[]).await?;
            return Ok(());
        }
        let started = self.start(&session, &live, text).await;
        let (proc_, rx, early) = match started {
            Ok(v) => v,
            Err(e) => {
                sessions::set_status(&self.db, session_id, SessionStatus::Error)?;
                return Err(e);
            }
        };
        *process = Some(proc_);
        let generation = live.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let pump = Pump {
            db: self.db.clone(),
            session,
            live: live.clone(),
            generation,
            text: String::new(),
        };
        tokio::spawn(pump.run(rx, early));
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
    ) -> Result<Started, ServiceError> {
        let mut spawned = self.spawn(session, session.cli_session_id.clone()).await?;
        spawned.session.send_message(text, &[]).await?;
        let mut early = Vec::new();
        if session.cli_session_id.is_none() {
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
                let mut fresh = self.spawn(session, None).await?;
                fresh.session.send_message(text, &[]).await?;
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

    /// Launches the session's CLI, resuming `resume` if given.
    async fn spawn(
        &self,
        session: &Session,
        resume: Option<String>,
    ) -> Result<Spawned, ServiceError> {
        let account = accounts::get(&self.db, session.account_id)?
            .ok_or(ServiceError::NotFound(session.account_id))?;
        let project = projects::get(&self.db, session.project_id)?
            .ok_or(ServiceError::NotFound(session.project_id))?;
        let dir = session.worktree_path.clone().unwrap_or(project.path);
        let options = SpawnOptions {
            model: session.model.clone(),
            resume,
            ..Default::default()
        };
        let adapter = (self.adapters)(session.client)?;
        Ok(adapter.spawn(&account.to_ref(), &dir, options).await?)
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
            .ok_or_else(|| {
                ServiceError::Adapter(AdapterError::Protocol(format!(
                    "no pending request {request_id}"
                )))
            })?;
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

    /// Ends a session's CLI process; the next message resumes it.
    pub async fn stop(&self, session_id: Uuid) -> Result<(), ServiceError> {
        sessions::get(&self.db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
        // Stopped first, so the pump does not mark the exit as a crash.
        sessions::set_status(&self.db, session_id, SessionStatus::Stopped)?;
        let live = self.live(session_id);
        let taken = live.process.lock().await.take();
        if let Some(mut p) = taken {
            p.shutdown().await?;
        }
        sessions::set_status(&self.db, session_id, SessionStatus::Stopped)?;
        Ok(())
    }

    /// Ends every CLI process (app quit), in parallel.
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
                let _ = sessions::set_status(&db, id, SessionStatus::Stopped);
                let taken = live.process.lock().await.take();
                if let Some(mut p) = taken {
                    let _ = p.shutdown().await;
                }
            });
        }
        tasks.join_all().await;
    }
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

/// Reads one process's events: stores, applies rules, forwards.
struct Pump {
    db: Arc<Db>,
    session: Session,
    live: Arc<Live>,
    generation: u64,
    /// Streamed text not stored yet; stored as one row when something else arrives.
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
        while let Some(e) = rx.recv().await {
            if !self.handle(e).await {
                break;
            }
        }
        self.flush_text();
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
            self.live.emit(&e);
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
            } => {
                let allowed = rules::matches(
                    &self.db,
                    self.session.project_id,
                    self.session.client,
                    tool,
                    input,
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
                    store(&e, "assistant");
                    store(&answered, "system");
                    self.live.emit(&answered);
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
            AgentEvent::TurnEnd { .. } => {
                // Only a running turn becomes idle: a turn that ends because
                // `stop` interrupted it stays stopped.
                let running = sessions::get(&self.db, id).ok().flatten().map(|s| s.status)
                    == Some(SessionStatus::Running);
                if running {
                    let _ = sessions::set_status(&self.db, id, SessionStatus::Idle);
                }
            }
            AgentEvent::Exited { .. } => {
                store(&e, "system");
                let crashed = sessions::get(&self.db, id).ok().flatten().map(|s| s.status)
                    == Some(SessionStatus::Running);
                let status = if crashed {
                    SessionStatus::Error
                } else {
                    SessionStatus::Stopped
                };
                let _ = sessions::set_status(&self.db, id, status);
                // Only forget the process if it is still ours (not a newer start).
                if self.live.generation.load(Ordering::SeqCst) == self.generation {
                    self.live.process.lock().await.take();
                    self.live.pending.lock().unwrap().clear();
                }
                self.live.emit(&e);
                return false;
            }
            _ => {}
        }
        store(&e, "assistant");
        self.live.emit(&e);
        true
    }
}
