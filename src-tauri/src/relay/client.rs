//! The desktop's link to its phones. While phone control is on, one task
//! keeps a WebSocket open to the channel's relay object (with the Nexum
//! account's access token), opens each phone frame, runs it through
//! `protocol::handle` against the real session service, and seals the
//! replies. Every live session event goes to the phones too, followed by a
//! fresh session list whenever a session's state may have changed. Phones
//! say `hello` and `ping`; the desktop remembers them in memory to show which
//! are connected. The reconnect rules follow `sync::realtime`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{broadcast, mpsc};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use uuid::Uuid;

use super::crypto::{Dir, RelayKey, Replay};
use super::protocol::{self, Desk};
use crate::commands::{ApiError, AppState};
use crate::events::{AgentEvent, PermissionDecision};
use crate::sessions::{self, SessionStatus, messages};
use crate::sync::realtime::{MAX_BACKOFF, MIN_BACKOFF, lifetime, refresh_deadline, ws_url};
use crate::sync::transport::TokenSource;
use crate::{accounts, projects};

/// The `sync_secrets` name of the pairing key.
pub const KEY_SECRET: &str = "relay_key";
/// The newest phone frame time opened (8 bytes, little endian): after a
/// restart, frames up to it stay refused though their nonces are forgotten.
const REPLAY_SECRET: &str = "relay_replay_newest";
/// A phone is shown as connected this long after its last frame (it pings every 25 s).
const CONNECTED_MS: i64 = 60_000;
/// Close code the relay uses for a forgotten channel.
const FORGOTTEN: u16 = 4003;
/// Longest session line sent to the phone, in characters.
const LINE_MAX: usize = 80;

/// A phone that said hello.
#[derive(Debug, Clone)]
struct Phone {
    name: String,
    seen: i64,
}

/// A phone as the desktop's settings show it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneInfo {
    pub name: String,
    pub connected: bool,
}

/// Phones seen since phone control started, by the id each phone made up.
#[derive(Default)]
pub struct Phones(Mutex<HashMap<String, Phone>>);

impl Phones {
    /// Records a `hello` or `ping` from a phone. Returns whether what the
    /// settings show changed (a new phone, or one that reconnected).
    fn note(&self, msg: &Value, now: i64) -> bool {
        let Some(id) = msg.get("phone").and_then(Value::as_str) else {
            return false;
        };
        let name = msg.get("name").and_then(Value::as_str);
        let mut map = self.0.lock().unwrap();
        let before = map.get(id).cloned();
        let entry = map.entry(id.to_string()).or_insert_with(|| Phone {
            name: String::new(),
            seen: now,
        });
        if let Some(n) = name {
            // A phone-chosen label: keep it short and on one line.
            entry.name = n.chars().filter(|c| !c.is_control()).take(40).collect();
        }
        entry.seen = now;
        before.is_none_or(|b| now - b.seen >= CONNECTED_MS || b.name != entry.name)
    }

    /// The phones, connected ones first.
    pub fn list(&self, now: i64) -> Vec<PhoneInfo> {
        let mut out: Vec<PhoneInfo> = self
            .0
            .lock()
            .unwrap()
            .values()
            .map(|p| PhoneInfo {
                name: p.name.clone(),
                connected: now - p.seen < CONNECTED_MS,
            })
            .collect();
        out.sort_by_key(|p| !p.connected);
        out
    }

    /// Forgets every phone.
    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }
}

/// Phone control's running state, managed by Tauri.
#[derive(Default)]
pub struct PhoneControl {
    task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    pub phones: Arc<Phones>,
}

impl PhoneControl {
    /// Starts (or restarts) the link with `key`.
    pub fn start(&self, app: AppHandle, key: RelayKey) {
        self.stop();
        let phones = self.phones.clone();
        let task = tauri::async_runtime::spawn(run(app, key, phones));
        *self.task.lock().unwrap() = Some(task);
    }

    /// Stops the link, if running.
    pub fn stop(&self) {
        if let Some(t) = self.task.lock().unwrap().take() {
            t.abort();
        }
    }
}

/// Starts phone control at launch when it was on.
pub fn start_saved(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Ok(ready) = &state.0 else { return };
    if let Some(key) = saved_key(&ready.db) {
        app.state::<PhoneControl>().start(app.clone(), key);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if let Ok(r) = &state.0 {
            super::commands::retry_forget(r).await;
        }
    });
}

/// The stored pairing key, if phone control is on.
pub fn saved_key(db: &crate::storage::Db) -> Option<RelayKey> {
    let bytes = crate::sync::secret_get(db, KEY_SECRET).ok()??;
    RelayKey::from_b64(std::str::from_utf8(&bytes).ok()?)
}

/// Milliseconds since the epoch.
fn now_ms() -> i64 {
    crate::storage::now_ms()
}

/// Reconnects forever (with backoff) until the channel is forgotten or the task is stopped.
async fn run(app: AppHandle, key: RelayKey, phones: Arc<Phones>) {
    let desk = Arc::new(AppDesk { app: app.clone() });
    // Kept across reconnects: a fresh one would let the relay replay a frame
    // it recorded before dropping the connection. Across restarts the saved
    // high-water mark does the same.
    let state = app.state::<AppState>();
    let newest = state
        .0
        .as_ref()
        .ok()
        .and_then(|r| crate::sync::secret_get(&r.db, REPLAY_SECRET).ok().flatten())
        .and_then(|b| <[u8; 8]>::try_from(b).ok())
        .map_or(0, i64::from_le_bytes);
    let mut replay = Replay::after(newest);
    let mut backoff = MIN_BACKOFF;
    loop {
        match connection(&app, &key, &phones, desk.clone(), &mut replay).await {
            Some(true) => backoff = MIN_BACKOFF,
            Some(false) => {}
            // Forgotten: nothing to reconnect to.
            None => return,
        }
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(MAX_BACKOFF);
    }
}

/// One connection. `Some(connected)` when it ended and may be retried,
/// `None` when the relay forgot the channel. Errors are not logged: they
/// could echo the token.
async fn connection(
    app: &AppHandle,
    key: &RelayKey,
    phones: &Phones,
    desk: Arc<AppDesk>,
    replay: &mut Replay,
) -> Option<bool> {
    let state = app.state::<AppState>();
    let ready = state.0.as_ref().ok()?;
    let sync = ready.sync.as_ref()?;
    let Ok(token) = sync.auth.token().await else {
        return Some(false);
    };
    let url = ws_url(
        sync.auth.config(),
        &format!("/v1/relay/desktop?channel={}", key.channel()),
    );
    let (Ok(mut req), Ok(auth)) = (
        url.into_client_request(),
        HeaderValue::from_str(&format!("Bearer {token}")),
    ) else {
        return Some(false);
    };
    req.headers_mut().insert("authorization", auth);
    let Ok((ws, _)) = connect_async(req).await else {
        return Some(false);
    };
    let (mut tx, mut rx) = ws.split();
    let mut feed = ready.sessions.subscribe();
    let (replies, mut outbox) = mpsc::channel::<Value>(64);
    let reopen_at = refresh_deadline(lifetime(&token));
    let send = |v: &Value| Message::text(key.seal(Dir::ToPhone, v, now_ms()));
    // Phones ask for history again after a reconnect, which refills this.
    let mut watch = protocol::Watch::default();
    loop {
        tokio::select! {
            msg = rx.next() => match msg {
                Some(Ok(Message::Text(t))) => {
                    let before = replay.newest();
                    let Some(m) = replay.open(key, Dir::ToDesktop, t.as_str(), now_ms()) else { continue };
                    // Saved before acting, so a crash right after can't reopen it.
                    if replay.newest() != before {
                        let _ = crate::sync::secret_put(&ready.db, REPLAY_SECRET, &replay.newest().to_le_bytes());
                    }
                    match m.get("type").and_then(Value::as_str) {
                        Some("hello" | "ping") => {
                            if phones.note(&m, now_ms()) {
                                let _ = app.emit("phone://changed", ());
                            }
                        }
                        // Run off the loop: a send can take a while to start its CLI.
                        kind => {
                            if kind == Some("history")
                                && let Some(id) = m.get("id").and_then(Value::as_str).and_then(|s| Uuid::parse_str(s).ok())
                            {
                                watch.open(id);
                            }
                            let (desk, replies) = (desk.clone(), replies.clone());
                            tokio::spawn(async move {
                                for r in protocol::handle(desk.as_ref(), &m).await {
                                    let _ = replies.send(r).await;
                                }
                            });
                        }
                    }
                }
                Some(Ok(Message::Close(Some(c)))) if u16::from(c.code) == FORGOTTEN => return None,
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return Some(true),
                Some(Ok(_)) => {}
            },
            Some(r) = outbox.recv() => {
                if tx.send(send(&r)).await.is_err() { return Some(true) }
            }
            ev = feed.recv() => {
                let frames = match ev {
                    Ok((id, e)) => {
                        let mut f = Vec::new();
                        if watch.wants(id) {
                            f.push(json!({"type": "event", "id": id, "event": protocol::for_phone(&e)}));
                        }
                        if changes_state(&e) {
                            f.push(json!({"type": "sessions", "sessions": desk.sessions()}));
                        }
                        f
                    }
                    // Missed events: the list is the part that must stay right.
                    Err(broadcast::error::RecvError::Lagged(_)) => vec![json!({"type": "sessions", "sessions": desk.sessions()})],
                    Err(broadcast::error::RecvError::Closed) => return Some(true),
                };
                for f in frames {
                    if tx.send(send(&f)).await.is_err() { return Some(true) }
                }
            }
            _ = tokio::time::sleep_until(reopen_at) => {
                let _ = tx.send(Message::Close(Some(tokio_tungstenite::tungstenite::protocol::CloseFrame {
                    code: CloseCode::Normal,
                    reason: "".into(),
                }))).await;
                return Some(true);
            }
        }
    }
}

/// Whether `e` can change a session's line or state in the phone's list.
fn changes_state(e: &AgentEvent) -> bool {
    matches!(
        e,
        AgentEvent::UserMessage { .. }
            | AgentEvent::TurnEnd { .. }
            | AgentEvent::PermissionRequest { .. }
            | AgentEvent::PermissionAnswered { .. }
            | AgentEvent::Exited { .. }
    )
}

/// The real desktop behind `protocol::Desk`.
struct AppDesk {
    app: AppHandle,
}

impl AppDesk {
    /// Runs `f` with the ready app state; `None` after a startup failure.
    fn with<T>(&self, f: impl FnOnce(&crate::commands::Ready) -> T) -> Option<T> {
        let state = self.app.state::<AppState>();
        state.0.as_ref().ok().map(f)
    }
}

#[async_trait]
impl Desk for AppDesk {
    fn sessions(&self) -> Vec<Value> {
        self.with(|r| {
            let colors: HashMap<Uuid, String> = accounts::list(&r.db)
                .unwrap_or_default()
                .into_iter()
                .map(|a| (a.id, a.color))
                .collect();
            let mut out = Vec::new();
            for p in projects::list(&r.db).unwrap_or_default() {
                for s in sessions::list(&r.db, p.id).unwrap_or_default() {
                    // Handed-off and synced sessions can't be continued here.
                    if s.handed_to.is_some() || s.origin_device.is_some() {
                        continue;
                    }
                    let state = if r.sessions.waiting(s.id) {
                        "waiting"
                    } else if s.status == SessionStatus::Running {
                        "working"
                    } else {
                        "idle"
                    };
                    let (line, at) = messages::last_text(&r.db, s.id)
                        .ok()
                        .flatten()
                        .unwrap_or((String::new(), s.created_at));
                    let line: String = line
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                        .chars()
                        .take(LINE_MAX)
                        .collect();
                    out.push(json!({
                        "id": s.id, "title": s.title, "project": p.name, "client": s.client,
                        "color": colors.get(&s.account_id), "state": state, "line": line, "at": at,
                    }));
                }
            }
            out
        })
        .unwrap_or_default()
    }

    fn controllable(&self, id: Uuid) -> bool {
        self.with(|r| sessions::get(&r.db, id).ok().flatten())
            .flatten()
            .is_some_and(|s| s.handed_to.is_none() && s.origin_device.is_none())
    }

    fn history(&self, id: Uuid) -> Vec<AgentEvent> {
        self.with(|r| messages::list(&r.db, id).unwrap_or_default())
            .unwrap_or_default()
            .into_iter()
            .map(|m| m.event)
            .collect()
    }

    async fn send(&self, id: Uuid, text: String) -> Result<(), String> {
        let state = self.app.state::<AppState>();
        let r = state.0.as_ref().map_err(|e| e.code.clone())?;
        let sink = remote_sink(self.app.clone(), id);
        r.sessions
            .send_with(id, &text, Vec::new(), sink)
            .await
            .map_err(|e| ApiError::from(e).code)
    }

    async fn answer(
        &self,
        id: Uuid,
        request: String,
        decision: PermissionDecision,
    ) -> Result<(), String> {
        let state = self.app.state::<AppState>();
        let r = state.0.as_ref().map_err(|e| e.code.clone())?;
        r.sessions
            .answer_permission(id, &request, decision)
            .await
            .map_err(|e| ApiError::from(e).code)
    }
}

/// A sink for turns the phone starts: the desktop window gets them as
/// `session://event`, so a chat open on screen keeps streaming.
pub(crate) fn remote_sink(app: AppHandle, id: Uuid) -> crate::sessions::service::EventSink {
    Arc::new(move |e: &AgentEvent| {
        let _ = app.emit("session://event", json!({"sessionId": id, "event": e}));
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phones_are_listed_with_their_connection() {
        let p = Phones::default();
        assert!(p.note(
            &json!({"type": "hello", "phone": "a", "name": "iPhone · Safari"}),
            0
        ));
        // A ping from a connected phone changes nothing on screen.
        assert!(!p.note(&json!({"type": "ping", "phone": "a"}), 20_000));
        assert!(!p.note(&json!({"type": "ping"}), 20_000));
        assert_eq!(
            p.list(30_000),
            vec![PhoneInfo {
                name: "iPhone · Safari".into(),
                connected: true
            }]
        );
        assert!(!p.list(90_000)[0].connected);
        // Coming back after a gap shows it connected again.
        assert!(p.note(&json!({"type": "ping", "phone": "a"}), 200_000));
        p.clear();
        assert!(p.list(0).is_empty());
    }
}
