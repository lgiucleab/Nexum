//! A small client for ACP, the Agent Client Protocol: newline-delimited
//! JSON-RPC 2.0 over a child process's stdin/stdout. It knows nothing about a
//! particular CLI (OpenCode today, Gemini later): it matches replies to
//! requests, turns `session/update` notifications into [`AgentEvent`]s, and
//! turns `session/request_permission` into a permission card. Every other
//! request from the agent is refused, because Nexum declares no file-system or
//! terminal capability and never acts for the agent.

use crate::events::{AgentEvent, PermissionDecision};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot};

/// JSON-RPC "method not found": the answer to agent requests Nexum doesn't serve.
const METHOD_NOT_FOUND: i64 = -32601;

/// What can go wrong talking to the agent.
#[derive(Debug, thiserror::Error)]
pub enum AcpError {
    /// The agent answered with a JSON-RPC error (a model failure, a bad request).
    #[error("{message}")]
    Rpc { code: i64, message: String },
    /// The agent's stdout closed before it answered: the process is gone.
    #[error("the agent closed the connection")]
    Closed,
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

/// Running numbers the agent reports, kept for the turn's end.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AcpUsage {
    /// Cost of the conversation so far, as the last `usage_update` said.
    pub cost: Option<f64>,
    /// Tokens the context holds now, and the window size.
    pub used: Option<u64>,
    pub size: Option<u64>,
}

/// State shared between the client and its reader task.
#[derive(Default)]
struct Shared {
    /// Requests waiting for their reply, by id.
    waiting: HashMap<u64, oneshot::Sender<Result<Value, AcpError>>>,
    /// Open permission requests: our string id → (the agent's raw id, its options).
    permissions: HashMap<String, (Value, Value)>,
    usage: AcpUsage,
    /// The `/` commands the agent last announced.
    commands: Vec<String>,
    /// While a session loads, its replayed history isn't re-emitted.
    replaying: bool,
    /// The session's start event, re-sent with the commands when they change.
    started: Option<AgentEvent>,
    next_id: u64,
    closed: bool,
}

/// One ACP connection. Cheap to clone; clones share the connection.
#[derive(Clone)]
pub struct AcpClient {
    writer: Arc<tokio::sync::Mutex<Option<Box<dyn AsyncWrite + Send + Unpin>>>>,
    shared: Arc<Mutex<Shared>>,
}

impl AcpClient {
    /// Starts reading `stdout`; events go to `events`. The returned handle
    /// finishes when the agent's stdout closes.
    pub fn start(
        stdin: impl AsyncWrite + Send + Unpin + 'static,
        stdout: impl AsyncRead + Send + Unpin + 'static,
        events: mpsc::Sender<AgentEvent>,
    ) -> (Self, tokio::task::JoinHandle<()>) {
        let client = AcpClient {
            writer: Arc::new(tokio::sync::Mutex::new(Some(Box::new(stdin)))),
            shared: Arc::default(),
        };
        let reader = client.clone();
        let handle = tokio::spawn(async move { reader.read_loop(stdout, events).await });
        (client, handle)
    }

    /// Sends a request and waits for its result.
    pub async fn request(&self, method: &str, params: Value) -> Result<Value, AcpError> {
        let (tx, rx) = oneshot::channel();
        let id = {
            let mut s = self.shared.lock().unwrap();
            if s.closed {
                return Err(AcpError::Closed);
            }
            s.next_id += 1;
            let id = s.next_id;
            s.waiting.insert(id, tx);
            id
        };
        self.write(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))
            .await?;
        rx.await.unwrap_or(Err(AcpError::Closed))
    }

    /// Sends a notification (no reply expected).
    pub async fn notify(&self, method: &str, params: Value) -> Result<(), AcpError> {
        self.write(&json!({"jsonrpc": "2.0", "method": method, "params": params}))
            .await
    }

    /// Answers the open permission request `id` with `decision`.
    pub async fn answer_permission(
        &self,
        id: &str,
        decision: PermissionDecision,
    ) -> Result<(), AcpError> {
        let (raw_id, options) = self
            .shared
            .lock()
            .unwrap()
            .permissions
            .remove(id)
            .ok_or_else(|| AcpError::Rpc {
                code: 0,
                message: format!("no open permission request {id}"),
            })?;
        let outcome = match permission_option(&options, decision) {
            Some(option) => json!({"outcome": "selected", "optionId": option}),
            None => json!({"outcome": "cancelled"}),
        };
        self.write(&json!({"jsonrpc": "2.0", "id": raw_id, "result": {"outcome": outcome}}))
            .await
    }

    /// Answers every open permission request "cancelled", as ACP asks of a
    /// client that cancels a turn.
    pub async fn cancel_permissions(&self) -> Result<(), AcpError> {
        let open: Vec<Value> = {
            let mut s = self.shared.lock().unwrap();
            s.permissions
                .drain()
                .map(|(_, (raw_id, _))| raw_id)
                .collect()
        };
        for id in open {
            self.write(&json!({"jsonrpc": "2.0", "id": id,
                "result": {"outcome": {"outcome": "cancelled"}}}))
                .await?;
        }
        Ok(())
    }

    /// While `on`, `session/update`s are dropped (history replayed by `session/load`).
    pub fn set_replaying(&self, on: bool) {
        self.shared.lock().unwrap().replaying = on;
    }

    /// Remembers the session's start event; a later command list re-sends it.
    pub fn set_started(&self, event: AgentEvent) {
        self.shared.lock().unwrap().started = Some(event);
    }

    /// The latest usage the agent reported.
    pub fn usage(&self) -> AcpUsage {
        self.shared.lock().unwrap().usage.clone()
    }

    /// The `/` commands the agent last announced.
    pub fn commands(&self) -> Vec<String> {
        self.shared.lock().unwrap().commands.clone()
    }

    /// Closes stdin, which asks the agent to exit.
    pub async fn close(&self) {
        self.writer.lock().await.take();
    }

    /// Writes one JSON line.
    async fn write(&self, msg: &Value) -> Result<(), AcpError> {
        let mut guard = self.writer.lock().await;
        let w = guard.as_mut().ok_or(AcpError::Closed)?;
        w.write_all(format!("{msg}\n").as_bytes()).await?;
        w.flush().await?;
        Ok(())
    }

    /// Reads the agent's stdout until it closes, routing every message.
    async fn read_loop(&self, stdout: impl AsyncRead + Unpin, events: mpsc::Sender<AgentEvent>) {
        let mut reader = BufReader::new(stdout);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            let Ok(msg) = serde_json::from_slice::<Value>(&buf) else {
                continue;
            };
            for event in self.route(&msg).await {
                // Nobody listening any more: keep draining so the agent never blocks.
                let _ = events.send(event).await;
            }
        }
        // Gone: every waiting request fails instead of hanging.
        let mut s = self.shared.lock().unwrap();
        s.closed = true;
        for (_, tx) in s.waiting.drain() {
            let _ = tx.send(Err(AcpError::Closed));
        }
    }

    /// Handles one message from the agent; returns the events it produces.
    async fn route(&self, msg: &Value) -> Vec<AgentEvent> {
        let method = msg["method"].as_str();
        let id = msg.get("id").filter(|v| !v.is_null());
        match (method, id) {
            // A reply to one of our requests.
            (None, Some(id)) => {
                let tx = id
                    .as_u64()
                    .and_then(|n| self.shared.lock().unwrap().waiting.remove(&n));
                if let Some(tx) = tx {
                    let result = match msg.get("error") {
                        Some(e) => Err(AcpError::Rpc {
                            code: e["code"].as_i64().unwrap_or(0),
                            message: e["message"].as_str().unwrap_or("").to_string(),
                        }),
                        None => Ok(msg["result"].clone()),
                    };
                    let _ = tx.send(result);
                }
                vec![]
            }
            (Some("session/request_permission"), Some(id)) => {
                let call = &msg["params"]["toolCall"];
                // JSON-RPC ids start over in every process; the tool call's id
                // doesn't, so cards from before a restart never match new ones.
                let key = match (call["toolCallId"].as_str(), id) {
                    (Some(tool), _) => tool.to_string(),
                    (None, Value::String(s)) => s.clone(),
                    (None, other) => other.to_string(),
                };
                self.shared
                    .lock()
                    .unwrap()
                    .permissions
                    .insert(key.clone(), (id.clone(), msg["params"]["options"].clone()));
                vec![AgentEvent::PermissionRequest {
                    id: key,
                    tool: call["title"].as_str().unwrap_or("").to_string(),
                    input: call["rawInput"].clone(),
                }]
            }
            // Any other request (fs/*, terminal/*): refused, we never act for the agent.
            // Written from its own task: the reader must never wait on stdin, or a
            // big prompt being written while the agent writes to us could deadlock.
            (Some(_), Some(id)) => {
                let (client, reply) = (
                    self.clone(),
                    json!({"jsonrpc": "2.0", "id": id, "error": {
                    "code": METHOD_NOT_FOUND, "message": "not supported by Nexum"}}),
                );
                tokio::spawn(async move { client.write(&reply).await });
                vec![]
            }
            (Some("session/update"), None) => {
                let update = &msg["params"]["update"];
                let mut s = self.shared.lock().unwrap();
                match update["sessionUpdate"].as_str() {
                    Some("usage_update") => {
                        s.usage = AcpUsage {
                            cost: update["cost"]["amount"].as_f64(),
                            used: update["used"].as_u64(),
                            size: update["size"].as_u64(),
                        };
                    }
                    Some("available_commands_update") => {
                        s.commands = update["availableCommands"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|c| c["name"].as_str().map(String::from))
                            .collect();
                        let commands = s.commands.clone();
                        if let Some(AgentEvent::SessionStarted { commands: c, .. }) = &mut s.started
                        {
                            *c = commands;
                            if !s.replaying {
                                return vec![s.started.clone().unwrap()];
                            }
                        }
                    }
                    _ => {}
                }
                if s.replaying {
                    vec![]
                } else {
                    map_update(update)
                }
            }
            _ => vec![],
        }
    }
}

/// The events one `session/update` produces (pure, so it can be tested alone).
/// Thinking, user echoes and bookkeeping updates produce none, like the Claude adapter.
pub fn map_update(update: &Value) -> Vec<AgentEvent> {
    let text = |v: &Value| v.as_str().unwrap_or("").to_string();
    match update["sessionUpdate"].as_str() {
        Some("agent_message_chunk") => {
            let t = text(&update["content"]["text"]);
            if t.is_empty() {
                vec![]
            } else {
                vec![AgentEvent::TextDelta { text: t }]
            }
        }
        Some("tool_call") => vec![AgentEvent::ToolCall {
            id: text(&update["toolCallId"]),
            name: text(&update["title"]),
            input: update["rawInput"].clone(),
        }],
        Some("tool_call_update") => match update["status"].as_str() {
            Some(status @ ("completed" | "failed")) => vec![AgentEvent::ToolResult {
                id: text(&update["toolCallId"]),
                output: update["content"].clone(),
                is_error: status == "failed",
            }],
            _ => vec![],
        },
        _ => vec![],
    }
}

/// The agent's option id for `decision`, chosen by the option's `kind`, with
/// the usual ids as a fallback. None when the agent offered no matching option.
pub fn permission_option(options: &Value, decision: PermissionDecision) -> Option<String> {
    let (kind, fallback) = match decision {
        PermissionDecision::Allow => ("allow_once", "once"),
        PermissionDecision::AlwaysAllow => ("allow_always", "always"),
        PermissionDecision::Deny => ("reject_once", "reject"),
    };
    let list = options.as_array()?;
    list.iter()
        .find(|o| o["kind"] == kind)
        .or_else(|| list.iter().find(|o| o["optionId"] == fallback))
        .and_then(|o| o["optionId"].as_str().map(String::from))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, duplex};

    /// The options OpenCode 1.19.6 offers on a permission request (spike, 2026-12-10).
    fn spike_options() -> Value {
        json!([
            {"optionId": "once", "kind": "allow_once", "name": "Allow once"},
            {"optionId": "always", "kind": "allow_always", "name": "Always allow"},
            {"optionId": "reject", "kind": "reject_once", "name": "Reject"}
        ])
    }

    #[test]
    fn text_chunks_become_text_deltas() {
        let u = json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "one"}});
        assert!(matches!(&map_update(&u)[..], [AgentEvent::TextDelta { text }] if text == "one"));
    }

    #[test]
    fn tool_call_then_failed_update_maps_to_error_result() {
        let call = json!({"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "bash", "rawInput": {"command": "ls"}});
        assert!(
            matches!(&map_update(&call)[..], [AgentEvent::ToolCall { id, name, .. }] if id == "c1" && name == "bash")
        );
        let running = json!({"sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "in_progress"});
        assert!(map_update(&running).is_empty());
        let failed = json!({"sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "failed", "content": []});
        assert!(
            matches!(&map_update(&failed)[..], [AgentEvent::ToolResult { id, is_error: true, .. }] if id == "c1")
        );
    }

    #[test]
    fn thoughts_commands_and_user_chunks_are_dropped() {
        for kind in [
            "agent_thought_chunk",
            "available_commands_update",
            "user_message_chunk",
            "usage_update",
        ] {
            let u = json!({"sessionUpdate": kind, "content": {"type": "text", "text": "x"}});
            assert!(map_update(&u).is_empty(), "{kind}");
        }
    }

    #[test]
    fn permission_option_picks_by_kind() {
        let o = spike_options();
        assert_eq!(
            permission_option(&o, PermissionDecision::Allow).as_deref(),
            Some("once")
        );
        assert_eq!(
            permission_option(&o, PermissionDecision::AlwaysAllow).as_deref(),
            Some("always")
        );
        assert_eq!(
            permission_option(&o, PermissionDecision::Deny).as_deref(),
            Some("reject")
        );
        // Ids alone are enough when an agent leaves `kind` out.
        let bare = json!([{"optionId": "reject"}]);
        assert_eq!(
            permission_option(&bare, PermissionDecision::Deny).as_deref(),
            Some("reject")
        );
        assert_eq!(permission_option(&bare, PermissionDecision::Allow), None);
    }

    /// A client wired to in-memory pipes: (client, agent's view of our stdin, agent's stdout writer, events).
    fn wired() -> (
        AcpClient,
        tokio::io::DuplexStream,
        tokio::io::DuplexStream,
        mpsc::Receiver<AgentEvent>,
    ) {
        let (our_stdin, agent_reads) = duplex(64 * 1024);
        let (agent_writes, our_stdout) = duplex(64 * 1024);
        let (tx, rx) = mpsc::channel(16);
        let (client, _) = AcpClient::start(our_stdin, our_stdout, tx);
        (client, agent_reads, agent_writes, rx)
    }

    /// Reads what the client wrote so far (waits briefly for it to arrive).
    async fn sent(pipe: &mut tokio::io::DuplexStream) -> String {
        let mut buf = vec![0; 64 * 1024];
        let n = tokio::time::timeout(std::time::Duration::from_secs(2), pipe.read(&mut buf))
            .await
            .expect("the client wrote nothing")
            .unwrap();
        String::from_utf8_lossy(&buf[..n]).into_owned()
    }

    #[tokio::test]
    async fn unknown_agent_requests_are_refused() {
        let (_client, mut agent_reads, mut agent_writes, mut rx) = wired();
        agent_writes
            .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"fs/write_text_file\",\"params\":{\"path\":\"/x\",\"content\":\"hi\"}}\n")
            .await
            .unwrap();
        let reply: Value = serde_json::from_str(sent(&mut agent_reads).await.trim()).unwrap();
        assert_eq!(reply["id"], 1);
        assert_eq!(reply["error"]["code"], -32601);
        assert!(rx.try_recv().is_err(), "a refused request makes no event");
    }

    #[tokio::test]
    async fn responses_resolve_matching_requests() {
        let (client, mut agent_reads, mut agent_writes, _rx) = wired();
        let pending = tokio::spawn(async move { client.request("initialize", json!({})).await });
        let req: Value = serde_json::from_str(sent(&mut agent_reads).await.trim()).unwrap();
        assert_eq!(req["method"], "initialize");
        let id = req["id"].as_u64().unwrap();
        // An unrelated notification first, then the matching reply.
        agent_writes
            .write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"update\":{\"sessionUpdate\":\"usage_update\",\"used\":1,\"size\":2,\"cost\":{\"amount\":0.5}}}}\n")
            .await
            .unwrap();
        agent_writes
            .write_all(
                format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{{\"ok\":true}}}}\n")
                    .as_bytes(),
            )
            .await
            .unwrap();
        assert_eq!(pending.await.unwrap().unwrap()["ok"], true);
    }

    #[tokio::test]
    async fn rpc_errors_and_closed_pipes_fail_the_request() {
        let (client, mut agent_reads, mut agent_writes, _rx) = wired();
        let c = client.clone();
        let pending = tokio::spawn(async move { c.request("session/prompt", json!({})).await });
        let req: Value = serde_json::from_str(sent(&mut agent_reads).await.trim()).unwrap();
        let id = req["id"].as_u64().unwrap();
        agent_writes
            .write_all(format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"error\":{{\"code\":-32603,\"message\":\"Model is unavailable.\"}}}}\n").as_bytes())
            .await
            .unwrap();
        assert!(
            matches!(pending.await.unwrap(), Err(AcpError::Rpc { code: -32603, message }) if message.contains("unavailable"))
        );
        // The agent exits: a request waiting for a reply fails instead of hanging.
        let pending =
            tokio::spawn(async move { client.request("session/prompt", json!({})).await });
        sent(&mut agent_reads).await;
        drop(agent_writes);
        assert!(matches!(pending.await.unwrap(), Err(AcpError::Closed)));
    }

    #[tokio::test]
    async fn permission_requests_become_cards_and_answers_echo_the_option() {
        let (client, mut agent_reads, mut agent_writes, mut rx) = wired();
        let req = json!({"jsonrpc": "2.0", "id": 0, "method": "session/request_permission", "params": {
            "toolCall": {"toolCallId": "c9", "title": "ls -la", "rawInput": {"command": "ls -la"}}, "options": spike_options()}});
        agent_writes
            .write_all(format!("{req}\n").as_bytes())
            .await
            .unwrap();
        let card = rx.recv().await.unwrap();
        let AgentEvent::PermissionRequest { id, tool, .. } = card else {
            panic!("{card:?}")
        };
        assert_eq!(tool, "ls -la");
        // The tool call's id, unique across restarts (JSON-RPC ids start over at 0).
        assert_eq!(id, "c9");
        client
            .answer_permission(&id, PermissionDecision::Deny)
            .await
            .unwrap();
        let reply: Value = serde_json::from_str(sent(&mut agent_reads).await.trim()).unwrap();
        assert_eq!(reply["id"], 0);
        assert_eq!(reply["result"]["outcome"]["optionId"], "reject");
    }

    #[tokio::test]
    async fn replayed_history_makes_no_events() {
        let (client, _agent_reads, mut agent_writes, mut rx) = wired();
        client.set_replaying(true);
        agent_writes
            .write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"text\":\"old\"}}}}\n")
            .await
            .unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(rx.try_recv().is_err());
    }
}
