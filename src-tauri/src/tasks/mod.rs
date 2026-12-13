//! Background task registry: the jobs the frontend can't see on its own (the
//! one-shot CLI runs behind Continue here, Hand off, Write with and Ask about
//! this chat, and the background limits reading). A list behind a mutex;
//! every change is announced with the whole list (`tasks://changed` in the
//! app). One-shots keep a cancel handle so Stop ends them. Finished entries
//! leave after an hour, and nothing is kept across restarts.

use crate::storage::now_ms;
use serde::Serialize;
use std::future::Future;
use std::sync::Mutex;
use tokio::sync::oneshot;
use uuid::Uuid;

#[cfg(test)]
mod tests;

/// How long a finished entry stays (ms).
pub const EXPIRY_MS: i64 = 60 * 60 * 1000;

/// What a task is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskKind {
    /// "Continue here": a summary for a new chat.
    ContinueHere,
    /// "Hand off": a summary for another account's chat.
    HandOff,
    /// "Write with <CLI>": a commit message.
    CommitMessage,
    /// A side chat's "Ask about this chat": a summary of the main chat.
    SideContext,
    /// The background limits reading of one account.
    Limits,
}

/// Where a task stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskState {
    Running,
    Done,
    Failed,
    Stopped,
}

/// One entry, as the frontend gets it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: Uuid,
    pub kind: TaskKind,
    /// The chat a one-shot works for.
    pub session_id: Option<Uuid>,
    pub project_id: Option<Uuid>,
    /// The account whose CLI runs.
    pub account_id: Option<Uuid>,
    pub state: TaskState,
    /// A failure's error code, or a limits reading's outcome (`read`, `prompt`…).
    pub note: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
}

/// What `register` needs.
#[derive(Debug, Clone)]
pub struct NewTask {
    pub kind: TaskKind,
    pub session_id: Option<Uuid>,
    pub project_id: Option<Uuid>,
    pub account_id: Option<Uuid>,
}

/// A one-shot ended by Stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stopped;

/// An entry and, while a one-shot runs, the handle that cancels it.
struct Entry {
    task: Task,
    cancel: Option<oneshot::Sender<()>>,
}

/// Called with the whole list after every change.
pub type Listener = Box<dyn Fn(&[Task]) + Send + Sync>;

/// The registry.
#[derive(Default)]
pub struct Tasks {
    entries: Mutex<Vec<Entry>>,
    listener: Mutex<Option<Listener>>,
}

impl Tasks {
    /// Sets who hears about changes (the app emits `tasks://changed`).
    pub fn set_listener(&self, listener: Listener) {
        *self.listener.lock().unwrap() = Some(listener);
    }

    /// Applies `f` to the entries, drops expired ones and announces the list.
    /// The listener runs under the lock, so announcements keep their order.
    fn change<T>(&self, f: impl FnOnce(&mut Vec<Entry>) -> T) -> T {
        let mut entries = self.entries.lock().unwrap();
        let out = f(&mut entries);
        prune(&mut entries, now_ms());
        if let Some(listener) = self.listener.lock().unwrap().as_ref() {
            listener(&snapshot(&entries));
        }
        out
    }

    /// Adds a running entry. A limits reading replaces its account's last one
    /// (the tab shows each account's newest outcome).
    fn add(&self, new: NewTask, cancel: Option<oneshot::Sender<()>>) -> Uuid {
        let id = Uuid::now_v7();
        self.change(|entries| {
            if new.kind == TaskKind::Limits {
                entries
                    .retain(|e| !(e.task.kind == new.kind && e.task.account_id == new.account_id));
            }
            entries.push(Entry {
                task: Task {
                    id,
                    kind: new.kind,
                    session_id: new.session_id,
                    project_id: new.project_id,
                    account_id: new.account_id,
                    state: TaskState::Running,
                    note: None,
                    started_at: now_ms(),
                    ended_at: None,
                },
                cancel,
            });
        });
        id
    }

    /// Adds a running entry with no Stop (the limits reading).
    pub fn register(&self, new: NewTask) -> Uuid {
        self.add(new, None)
    }

    /// Sets a running entry's note.
    pub fn update(&self, id: Uuid, note: &str) {
        self.change(|entries| {
            if let Some(e) = entries.iter_mut().find(|e| e.task.id == id) {
                e.task.note = Some(note.to_string());
            }
        });
    }

    /// Ends an entry in `state` with `note`; one already ended is left alone
    /// (a Stop won the race).
    pub fn finish(&self, id: Uuid, state: TaskState, note: Option<String>) {
        self.change(|entries| {
            if let Some(e) = entries
                .iter_mut()
                .find(|e| e.task.id == id && e.task.state == TaskState::Running)
            {
                e.task.state = state;
                e.task.note = note;
                e.task.ended_at = Some(now_ms());
                e.cancel = None;
            }
        });
    }

    /// Stops a running one-shot; false when there is nothing to stop.
    pub fn stop(&self, id: Uuid) -> bool {
        self.change(|entries| {
            let Some(e) = entries.iter_mut().find(|e| e.task.id == id) else {
                return false;
            };
            let Some(cancel) = e.cancel.take() else {
                return false;
            };
            e.task.state = TaskState::Stopped;
            e.task.ended_at = Some(now_ms());
            // The run may have just ended: then nothing listens any more.
            let _ = cancel.send(());
            true
        })
    }

    /// Removes a finished entry; false for a running or unknown one.
    pub fn dismiss(&self, id: Uuid) -> bool {
        self.change(|entries| {
            let before = entries.len();
            entries.retain(|e| e.task.id != id || e.task.state == TaskState::Running);
            entries.len() < before
        })
    }

    /// The entries now.
    pub fn list(&self) -> Vec<Task> {
        self.list_at(now_ms())
    }

    /// The entries at time `now` (ms), dropping those expired by then.
    pub fn list_at(&self, now: i64) -> Vec<Task> {
        let mut entries = self.entries.lock().unwrap();
        prune(&mut entries, now);
        snapshot(&entries)
    }

    /// Runs a one-shot as a cancellable entry: done on `Ok`, failed on `Err`
    /// (with `note`'s text, an error code), stopped when Stop wins, in which
    /// case `work` is dropped (and with it the CLI's process tree).
    pub async fn run<T, E>(
        &self,
        new: NewTask,
        work: impl Future<Output = Result<T, E>>,
        note: impl Fn(&E) -> Option<String>,
    ) -> Result<Result<T, E>, Stopped> {
        let (tx, rx) = oneshot::channel();
        let id = self.add(new, Some(tx));
        tokio::select! {
            r = work => {
                match &r {
                    Ok(_) => self.finish(id, TaskState::Done, None),
                    Err(e) => self.finish(id, TaskState::Failed, note(e)),
                }
                Ok(r)
            }
            // A dropped sender (the entry went) counts as a stop too.
            _ = rx => Err(Stopped),
        }
    }
}

/// Drops finished entries older than `EXPIRY_MS` at `now`.
fn prune(entries: &mut Vec<Entry>, now: i64) {
    entries.retain(|e| e.task.ended_at.is_none_or(|t| now - t < EXPIRY_MS));
}

/// The tasks of `entries`, in the order they were registered.
fn snapshot(entries: &[Entry]) -> Vec<Task> {
    entries.iter().map(|e| e.task.clone()).collect()
}
