//! Tauri commands for the phase 0 debug screen: a shell in a PTY and a raw
//! Claude chat session. Output is streamed to the frontend through Tauri
//! `Channel`s passed in by the caller, so no output is lost between starting
//! a process and subscribing to its events.

use crate::adapters::claude::ClaudeAdapter;
use crate::adapters::pty::{PtyEvent, PtyService};
use crate::adapters::{AccountRef, AgentAdapter, AgentSession, ClientKind, SpawnOptions};
use crate::events::{AgentEvent, PermissionDecision};
use base64::Engine;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use tauri::State;
use tauri::ipc::Channel;
use tokio::sync::Mutex;

/// A message on a PTY channel. Bytes are base64 because terminal output is
/// not guaranteed to be valid UTF-8 at chunk boundaries.
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PtyMessage {
    Data { data: String },
    Exit { code: Option<u32> },
}

/// Open chat sessions, keyed by an id handed to the frontend.
#[derive(Default)]
pub struct ChatSessions(Mutex<HashMap<String, Box<dyn AgentSession>>>);

impl ChatSessions {
    /// Shuts down every open session. Called when the app quits, so no CLI
    /// process outlives Nexum.
    pub async fn shutdown_all(&self) {
        // In parallel: each shutdown may wait a few seconds for its CLI.
        let mut tasks = tokio::task::JoinSet::new();
        for (_, mut s) in self.0.lock().await.drain() {
            tasks.spawn(async move {
                let _ = s.shutdown().await;
            });
        }
        tasks.join_all().await;
    }
}

/// The user's default shell: `$SHELL` on macOS/Linux, `%COMSPEC%` on Windows.
/// Never assumes bash (rule 4).
fn default_shell() -> PathBuf {
    let var = if cfg!(windows) { "COMSPEC" } else { "SHELL" };
    std::env::var_os(var)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(if cfg!(windows) { "cmd.exe" } else { "/bin/sh" }))
}

/// The user's home folder, used as the shell's starting folder.
fn home_dir() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

/// Opens the user's shell in a PTY and streams its output to `on_output`.
#[tauri::command]
pub fn pty_open_shell(
    pty: State<'_, PtyService>,
    cols: u16,
    rows: u16,
    on_output: Channel<PtyMessage>,
) -> Result<String, String> {
    // Tell the shell it is talking to a capable terminal (xterm.js).
    let env = [("TERM".into(), "xterm-256color".into())];
    pty.open(
        &default_shell(),
        &[],
        &home_dir(),
        &env,
        cols,
        rows,
        Box::new(move |event| {
            let msg = match event {
                PtyEvent::Data(d) => PtyMessage::Data {
                    data: base64::engine::general_purpose::STANDARD.encode(d),
                },
                PtyEvent::Exit(code) => PtyMessage::Exit { code },
            };
            let _ = on_output.send(msg);
        }),
    )
    .map_err(|e| e.to_string())
}

/// Sends typed input to a PTY.
#[tauri::command]
pub fn pty_write(pty: State<'_, PtyService>, id: String, data: String) -> Result<(), String> {
    pty.write(&id, data.as_bytes()).map_err(|e| e.to_string())
}

/// Resizes a PTY to match the terminal view.
#[tauri::command]
pub fn pty_resize(
    pty: State<'_, PtyService>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    pty.resize(&id, cols, rows).map_err(|e| e.to_string())
}

/// Kills a PTY's program.
#[tauri::command]
pub fn pty_kill(pty: State<'_, PtyService>, id: String) -> Result<(), String> {
    pty.kill(&id).map_err(|e| e.to_string())
}

/// Starts a Claude session with the default login in `project_dir` and
/// streams its normalized events to `on_event`.
#[tauri::command]
pub async fn chat_start(
    chats: State<'_, ChatSessions>,
    project_dir: String,
    on_event: Channel<AgentEvent>,
) -> Result<String, String> {
    let account = AccountRef {
        id: uuid::Uuid::now_v7(),
        client: ClientKind::Claude,
        config_dir: None,
    };
    let spawned = ClaudeAdapter::default()
        .spawn(
            &account,
            &PathBuf::from(project_dir),
            SpawnOptions::default(),
        )
        .await
        .map_err(|e| e.to_string())?;
    let mut events = spawned.events;
    tokio::spawn(async move {
        while let Some(e) = events.recv().await {
            if on_event.send(e).is_err() {
                break; // the window is gone
            }
        }
    });
    let id = uuid::Uuid::now_v7().to_string();
    chats.0.lock().await.insert(id.clone(), spawned.session);
    Ok(id)
}

/// Sends a user message to a chat session.
#[tauri::command]
pub async fn chat_send(
    chats: State<'_, ChatSessions>,
    id: String,
    text: String,
) -> Result<(), String> {
    let mut map = chats.0.lock().await;
    let session = map.get_mut(&id).ok_or_else(|| format!("no chat {id}"))?;
    session
        .send_message(&text, &[])
        .await
        .map_err(|e| e.to_string())
}

/// Answers a permission request in a chat session.
#[tauri::command]
pub async fn chat_answer_permission(
    chats: State<'_, ChatSessions>,
    id: String,
    request_id: String,
    decision: PermissionDecision,
) -> Result<(), String> {
    let mut map = chats.0.lock().await;
    let session = map.get_mut(&id).ok_or_else(|| format!("no chat {id}"))?;
    session
        .answer_permission(&request_id, decision)
        .await
        .map_err(|e| e.to_string())
}

/// Ends a chat session and its CLI process.
#[tauri::command]
pub async fn chat_stop(chats: State<'_, ChatSessions>, id: String) -> Result<(), String> {
    let session = chats.0.lock().await.remove(&id);
    match session {
        Some(mut s) => s.shutdown().await.map_err(|e| e.to_string()),
        None => Err(format!("no chat {id}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::AdapterError;
    use crate::events::UsageInfo;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// A session that only counts how often it was shut down.
    struct CountingSession(Arc<AtomicUsize>);

    #[async_trait::async_trait]
    impl AgentSession for CountingSession {
        async fn send_message(&mut self, _: &str, _: &[PathBuf]) -> Result<(), AdapterError> {
            Ok(())
        }
        async fn answer_permission(
            &mut self,
            _: &str,
            _: PermissionDecision,
        ) -> Result<(), AdapterError> {
            Ok(())
        }
        fn usage(&self) -> Option<UsageInfo> {
            None
        }
        async fn interrupt(&mut self) -> Result<(), AdapterError> {
            Ok(())
        }
        async fn shutdown(&mut self) -> Result<(), AdapterError> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
    }

    #[tokio::test]
    async fn shutdown_all_stops_every_chat() {
        let count = Arc::new(AtomicUsize::new(0));
        let chats = ChatSessions::default();
        for id in ["a", "b"] {
            chats
                .0
                .lock()
                .await
                .insert(id.into(), Box::new(CountingSession(count.clone())));
        }
        chats.shutdown_all().await;
        assert_eq!(count.load(Ordering::SeqCst), 2);
        assert!(chats.0.lock().await.is_empty());
    }
}
