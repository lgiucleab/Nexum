//! Claude Code adapter. Runs `claude -p` in stream-json mode (one long-lived
//! process per session, several turns over stdin) and translates its JSON
//! lines into normalized [`AgentEvent`]s.
//!
//! Format notes (Claude Code 2.1.330, recorded in `tests/fixtures/claude/`):
//! - `system/init` carries the `session_id` that `--resume` needs.
//! - With `--include-partial-messages`, text arrives as `stream_event`
//!   `content_block_delta`/`text_delta`; the later full `assistant` message
//!   repeats it, so assistant *text* is ignored to avoid duplicates, while its
//!   complete `tool_use` blocks become `ToolCall`s.
//! - `user` messages carry `tool_result` blocks plus a `tool_use_result`
//!   object with a `structuredPatch` for file edits.
//! - `rate_limit_event` carries the five-hour and seven-day windows.
//! - `result` ends a turn.
//! - With `--permission-prompt-tool stdio`, permission prompts arrive as
//!   `control_request` (`subtype: "can_use_tool"`) and are answered with a
//!   `control_response` line on stdin.

use super::{
    AccountRef, AdapterError, AgentAdapter, AgentSession, Capabilities, ClientKind, SpawnOptions,
    Spawned, discovery,
};
use crate::events::{AgentEvent, PermissionDecision, UsageInfo};
use crate::process::{RunError, output_within, spawn_tree};
use async_trait::async_trait;
use process_wrap::tokio::*;
use serde_json::Value;
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::ChildStdin;
use tokio::sync::mpsc;

/// SIGTERM's number, without pulling in libc for one constant.
#[cfg(unix)]
fn libc_sigterm() -> i32 {
    15
}

/// Launches Claude Code sessions.
#[derive(Debug, Clone, Default)]
pub struct ClaudeAdapter {
    /// Explicit path to the `claude` executable (user setting); `None` = discovery.
    pub cli_override: Option<PathBuf>,
    /// Extra environment for the child process (used by tests; never credentials).
    pub extra_env: Vec<(OsString, OsString)>,
}

#[async_trait]
impl AgentAdapter for ClaudeAdapter {
    fn supports(&self) -> Capabilities {
        Capabilities {
            chat: true,
            permissions: true,
            usage: true,
            resume: true,
            terminal_only: false,
        }
    }

    fn interactive(
        &self,
        account: &AccountRef,
        options: &SpawnOptions,
        new_id: Option<&str>,
    ) -> Result<crate::accounts::claude::LaunchSpec, AdapterError> {
        let cli = discovery::find_cli(ClientKind::Claude, self.cli_override.as_deref())
            .ok_or(AdapterError::CliNotFound(ClientKind::Claude))?;
        let mut env = child_env(&cli, account);
        env.extend(self.extra_env.iter().cloned());
        Ok(crate::accounts::claude::LaunchSpec {
            args: interactive_args(options, new_id),
            program: cli,
            env,
        })
    }

    async fn one_shot(
        &self,
        account: &AccountRef,
        dir: &Path,
        prompt: &str,
        stdin: &str,
    ) -> Result<String, AdapterError> {
        let cli = discovery::find_cli(ClientKind::Claude, self.cli_override.as_deref())
            .ok_or(AdapterError::CliNotFound(ClientKind::Claude))?;
        let mut cmd = tokio::process::Command::new(&cli);
        cmd.args(one_shot_args(prompt))
            .current_dir(dir)
            .envs(child_env(&cli, account))
            .envs(self.extra_env.iter().map(|(k, v)| (k, v)));
        // Past the limit the whole tree goes: on Windows the real CLI is a
        // grandchild of the npm shim, and would otherwise keep using the account.
        let out = output_within(cmd, Some(stdin.to_string()), ONE_SHOT_TIMEOUT)
            .await
            .map_err(|e| match e {
                RunError::Io(e) => AdapterError::Io(e),
                RunError::Timeout => AdapterError::Spawn("the CLI took too long".into()),
                RunError::Spawn(e) => AdapterError::Spawn(e.to_string()),
            })?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(AdapterError::Spawn(err));
        }
        // Windows replies may end lines with \r\n; commit messages use \n.
        Ok(String::from_utf8_lossy(&out.stdout)
            .replace("\r\n", "\n")
            .trim()
            .to_string())
    }

    async fn spawn(
        &self,
        account: &AccountRef,
        project_dir: &Path,
        options: SpawnOptions,
    ) -> Result<Spawned, AdapterError> {
        let cli = discovery::find_cli(ClientKind::Claude, self.cli_override.as_deref())
            .ok_or(AdapterError::CliNotFound(ClientKind::Claude))?;
        let mut cmd = build_command(&cli, account, project_dir, &options);
        cmd.envs(self.extra_env.iter().map(|(k, v)| (k, v)));
        let mut child = spawn_tree(cmd).map_err(|e| AdapterError::Spawn(e.to_string()))?;
        let stdin = child.stdin().take();
        let stdout = child.stdout().take().expect("stdout is piped");
        let stderr = child.stderr().take().expect("stderr is piped");
        let child: SharedChild = Arc::new(tokio::sync::Mutex::new(child));

        let (tx, rx) = mpsc::channel(256);
        let usage = Arc::new(Mutex::new(None));
        let pending: Arc<Mutex<HashMap<String, Value>>> = Arc::default();

        // stdout → normalized events. Usage is cached so `usage()` can answer
        // without the caller tracking events; permission inputs are kept because
        // an "allow" reply must echo the tool input back to the CLI. When stdout
        // closes, the CLI is gone: report its exit so the UI never waits forever.
        let (out_tx, out_usage, out_pending, out_child) =
            (tx.clone(), usage.clone(), pending.clone(), child.clone());
        tokio::spawn(async move {
            for_each_line(
                stdout,
                |line| {
                    let events = parse_line(line);
                    for event in &events {
                        match event {
                            AgentEvent::Usage(u) => *out_usage.lock().unwrap() = Some(u.clone()),
                            AgentEvent::PermissionRequest { id, input, .. } => {
                                out_pending
                                    .lock()
                                    .unwrap()
                                    .insert(id.clone(), input.clone());
                            }
                            _ => {}
                        }
                    }
                    events
                },
                &out_tx,
            )
            .await;
            let code = exit_code(&out_child).await;
            let _ = out_tx.send(AgentEvent::Exited { code }).await;
        });
        // stderr → Error events, so CLI warnings and crashes are visible.
        tokio::spawn(async move {
            for_each_line(
                stderr,
                |line| {
                    if line.trim().is_empty() {
                        vec![]
                    } else {
                        vec![AgentEvent::Error {
                            message: line.to_string(),
                        }]
                    }
                },
                &tx,
            )
            .await;
        });

        Ok(Spawned {
            session: Box::new(ClaudeSession {
                child,
                stdin,
                usage,
                pending,
                next_request: 0,
            }),
            events: rx,
        })
    }
}

/// The CLI process (and everything it starts), shared between the session
/// and the task that reports its exit.
type SharedChild = Arc<tokio::sync::Mutex<Box<dyn ChildWrapper>>>;

/// Reads `pipe` line by line, maps each line to events and sends them.
/// Invalid UTF-8 is replaced instead of ending the loop, and the pipe keeps
/// being drained even when nobody listens, so the CLI never blocks on a full pipe.
async fn for_each_line<R, F>(pipe: R, mut map: F, tx: &mpsc::Sender<AgentEvent>)
where
    R: tokio::io::AsyncRead + Unpin,
    F: FnMut(&str) -> Vec<AgentEvent>,
{
    let mut reader = BufReader::new(pipe);
    let mut buf = Vec::new();
    let mut listening = true;
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf).await {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        if !listening {
            continue;
        }
        let line = String::from_utf8_lossy(&buf);
        for event in map(line.trim_end_matches(['\r', '\n'])) {
            if tx.send(event).await.is_err() {
                listening = false;
                break;
            }
        }
    }
}

/// Waits (up to 10 s) for the CLI to be reaped and returns its exit code.
/// Polls so it never holds the lock that `shutdown` needs.
async fn exit_code(child: &SharedChild) -> Option<i32> {
    for _ in 0..200 {
        match child.lock().await.try_wait() {
            Ok(Some(status)) => return status.code(),
            Ok(None) => {}
            Err(_) => return None,
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    None
}

/// One running `claude -p` process.
pub struct ClaudeSession {
    child: SharedChild,
    /// `None` after shutdown started (closing stdin tells the CLI to finish).
    stdin: Option<ChildStdin>,
    usage: Arc<Mutex<Option<UsageInfo>>>,
    /// Open permission requests: request id → tool input.
    pending: Arc<Mutex<HashMap<String, Value>>>,
    /// Counter for control-request ids.
    next_request: u64,
}

impl ClaudeSession {
    /// Writes one raw line to the CLI's stdin.
    async fn write_line(&mut self, line: &str) -> Result<(), AdapterError> {
        let stdin = self
            .stdin
            .as_mut()
            .ok_or(AdapterError::Protocol("session is shut down".into()))?;
        stdin.write_all(line.as_bytes()).await?;
        stdin.flush().await?;
        Ok(())
    }
}

#[async_trait]
impl AgentSession for ClaudeSession {
    async fn send_message(
        &mut self,
        text: &str,
        attachments: &[PathBuf],
    ) -> Result<(), AdapterError> {
        self.write_line(&encode_user_message_with(text, attachments)?)
            .await
    }

    async fn answer_permission(
        &mut self,
        id: &str,
        decision: PermissionDecision,
    ) -> Result<(), AdapterError> {
        let input =
            self.pending.lock().unwrap().remove(id).ok_or_else(|| {
                AdapterError::Protocol(format!("no open permission request {id}"))
            })?;
        self.write_line(&encode_permission_response(id, decision, &input))
            .await
    }

    fn usage(&self) -> Option<UsageInfo> {
        self.usage.lock().unwrap().clone()
    }

    async fn interrupt(&mut self) -> Result<(), AdapterError> {
        self.next_request += 1;
        let req = serde_json::json!({
            "type": "control_request",
            "request_id": format!("nexum-{}", self.next_request),
            "request": { "subtype": "interrupt" },
        });
        self.write_line(&format!("{req}\n")).await
    }

    async fn shutdown(&mut self) -> Result<(), AdapterError> {
        // 1. Stop the current turn (closing stdin alone lets a running turn,
        //    tools included, carry on). Best effort: the CLI may be gone already.
        let _ = self.interrupt().await;
        // 2. Closing stdin asks the CLI to exit; give it a second.
        self.stdin.take();
        let mut child = self.child.lock().await;
        let exited = tokio::time::timeout(Duration::from_secs(1), child.wait())
            .await
            .is_ok();
        // 3. On Unix, ask the whole group to terminate so tools the agent
        //    started (dev servers, watchers) can clean up.
        #[cfg(unix)]
        if !exited {
            let _ = child.signal(libc_sigterm());
            let _ = tokio::time::timeout(Duration::from_millis(500), child.wait()).await;
        }
        // 4. Kill whatever is left of the tree, even after a clean exit:
        //    grandchildren the agent started outlive their parent otherwise.
        //    Errors here mean "nothing left to kill".
        let _ = child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;
        // Windows has no step 3: the Job Object kill in step 4 ends the tree.
        #[cfg(windows)]
        let _ = exited;
        Ok(())
    }
}

/// How long a one-shot run may take.
const ONE_SHOT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);

/// Arguments for a one-shot run: print mode, plain text reply.
pub fn one_shot_args(prompt: &str) -> Vec<OsString> {
    ["-p", prompt, "--output-format", "text"]
        .map(OsString::from)
        .to_vec()
}

/// Arguments that put Claude Code in multi-turn stream-json mode.
pub fn build_args(opts: &SpawnOptions) -> Vec<OsString> {
    let mut args: Vec<OsString> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        // Permission prompts come to Nexum over the same stdout/stdin pipe as
        // `control_request`/`control_response` lines (spike 3), so no MCP server,
        // socket or extra process is needed.
        "--permission-prompt-tool",
        "stdio",
    ]
    .into_iter()
    .map(OsString::from)
    .collect();
    let mut flag = |name: &str, value: &Option<String>| {
        if let Some(v) = value {
            args.push(name.into());
            args.push(v.into());
        }
    };
    flag("--resume", &opts.resume);
    flag("--model", &opts.model);
    flag("--permission-mode", &opts.permission_mode);
    // Claude defaults to medium effort; the other CLIs keep their own default.
    let effort = opts.effort.clone().unwrap_or_else(|| "medium".into());
    flag("--effort", &Some(effort));
    if opts.fork && opts.resume.is_some() {
        args.push("--fork-session".into());
    }
    args.extend(opts.extra_args.iter().map(OsString::from));
    args
}

/// Arguments for the interactive CLI (the CLI view, in a PTY): no print
/// mode or JSON streams. A chat that already has a CLI id resumes it; a new
/// one starts under `new_id` so the chat can resume it afterwards.
pub fn interactive_args(opts: &SpawnOptions, new_id: Option<&str>) -> Vec<OsString> {
    let mut args = Vec::new();
    let mut flag = |name: &str, value: Option<&str>| {
        if let Some(v) = value {
            args.push(OsString::from(name));
            args.push(OsString::from(v));
        }
    };
    match &opts.resume {
        Some(id) => flag("--resume", Some(id)),
        None => flag("--session-id", new_id),
    }
    flag("--model", opts.model.as_deref());
    flag("--effort", Some(opts.effort.as_deref().unwrap_or("medium")));
    flag("--permission-mode", opts.permission_mode.as_deref());
    // A fork starts its copy under `new_id`, so the chat can resume the copy.
    if let (true, Some(_), Some(id)) = (opts.fork, &opts.resume, new_id) {
        args.extend(["--fork-session", "--session-id", id].map(OsString::from));
    }
    args.extend(opts.extra_args.iter().map(OsString::from));
    args
}

/// Builds the full command for a session without starting it, so tests can
/// check program, arguments, environment and working folder.
pub fn build_command(
    cli: &Path,
    account: &AccountRef,
    project_dir: &Path,
    opts: &SpawnOptions,
) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(cli);
    cmd.args(build_args(opts))
        .current_dir(project_dir)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        // If Nexum crashes or drops the session, the CLI must not outlive it.
        .kill_on_drop(true);
    cmd.envs(child_env(cli, account));
    cmd
}

/// Environment variables every Claude child process (session, status,
/// sign-in) gets on top of Nexum's own.
pub fn child_env(cli: &Path, account: &AccountRef) -> Vec<(OsString, OsString)> {
    discovery::account_env(ClientKind::Claude, cli, account.config_dir.as_deref())
}

/// Encodes one user message as a stream-json input line (with trailing newline).
pub fn encode_user_message(text: &str) -> String {
    let msg = serde_json::json!({
        "type": "user",
        "message": { "role": "user", "content": text },
    });
    // serde_json escapes newlines inside strings, so this is always one line.
    format!("{msg}\n")
}

/// Encodes a user message with attachments as content blocks (images and
/// PDFs as base64, Markdown as a text document), the text last. Without
/// attachments it is [`encode_user_message`].
pub fn encode_user_message_with(text: &str, attachments: &[PathBuf]) -> std::io::Result<String> {
    use base64::Engine;
    if attachments.is_empty() {
        return Ok(encode_user_message(text));
    }
    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
    let mut content = Vec::with_capacity(attachments.len() + 1);
    for path in attachments {
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        let mime = crate::attachments::mime_of(name).unwrap_or("application/octet-stream");
        let bytes = crate::sealed::read(path)?;
        content.push(match mime {
            "application/pdf" => serde_json::json!({"type": "document",
                "source": {"type": "base64", "media_type": mime, "data": b64(&bytes)}}),
            "text/markdown" => serde_json::json!({"type": "document",
                "source": {"type": "text", "media_type": "text/plain",
                    "data": String::from_utf8_lossy(&bytes)}, "title": name}),
            _ => serde_json::json!({"type": "image",
                "source": {"type": "base64", "media_type": mime, "data": b64(&bytes)}}),
        });
    }
    // An empty text block is refused, and a message may be attachments alone.
    if !text.is_empty() {
        content.push(serde_json::json!({"type": "text", "text": text}));
    }
    let msg = serde_json::json!({"type": "user", "message": {"role": "user", "content": content}});
    Ok(format!("{msg}\n"))
}

/// Encodes the answer to a `can_use_tool` control request as a stdin line.
/// `input` is the tool input from the request; allowing returns it unchanged.
pub fn encode_permission_response(
    request_id: &str,
    decision: PermissionDecision,
    input: &Value,
) -> String {
    let response = match decision {
        // "Always allow" is remembered by Nexum per project (phase 1), never
        // written into the account's CLI settings, so the CLI just sees "allow".
        PermissionDecision::Allow | PermissionDecision::AlwaysAllow => {
            serde_json::json!({ "behavior": "allow", "updatedInput": input })
        }
        PermissionDecision::Deny => {
            serde_json::json!({ "behavior": "deny", "message": "Denied by the user in Nexum" })
        }
    };
    let line = serde_json::json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": request_id, "response": response },
    });
    format!("{line}\n")
}

/// Translates one stdout line into zero or more normalized events.
pub fn parse_line(line: &str) -> Vec<AgentEvent> {
    let line = line.trim();
    if line.is_empty() {
        return vec![];
    }
    let unknown = || {
        vec![AgentEvent::Unknown {
            raw: line.to_string(),
        }]
    };
    let Ok(v) = serde_json::from_str::<Value>(line) else {
        return unknown();
    };
    let str_of = |v: &Value| v.as_str().map(str::to_string);
    match v["type"].as_str() {
        Some("system") => match v["subtype"].as_str() {
            Some("init") => {
                let names = |key: &str| {
                    v[key]
                        .as_array()
                        .map(|a| a.iter().filter_map(str_of).collect())
                        .unwrap_or_default()
                };
                vec![AgentEvent::SessionStarted {
                    cli_session_id: str_of(&v["session_id"]).unwrap_or_default(),
                    model: str_of(&v["model"]),
                    // `slash_commands` already leaves out `terminal_slash_commands`.
                    commands: names("slash_commands"),
                    skills: names("skills"),
                    models: vec![],
                    modes: vec![],
                }]
            }
            // status, hooks, commands_changed, post_turn_summary: nothing for the UI yet.
            _ => vec![],
        },
        Some("stream_event") => {
            let delta = &v["event"]["delta"];
            if v["event"]["type"] == "content_block_delta" && delta["type"] == "text_delta" {
                str_of(&delta["text"])
                    .map(|text| vec![AgentEvent::TextDelta { text }])
                    .unwrap_or_default()
            } else {
                vec![]
            }
        }
        Some("assistant") => content_blocks(&v)
            .filter(|b| b["type"] == "tool_use")
            .map(|b| AgentEvent::ToolCall {
                id: str_of(&b["id"]).unwrap_or_default(),
                name: str_of(&b["name"]).unwrap_or_default(),
                input: b["input"].clone(),
            })
            .collect(),
        Some("user") => {
            let mut out: Vec<AgentEvent> = content_blocks(&v)
                .filter(|b| b["type"] == "tool_result")
                .map(|b| AgentEvent::ToolResult {
                    id: str_of(&b["tool_use_id"]).unwrap_or_default(),
                    output: b["content"].clone(),
                    is_error: b["is_error"].as_bool().unwrap_or(false),
                })
                .collect();
            out.extend(diff_from_tool_result(&v["tool_use_result"]));
            out
        }
        Some("rate_limit_event") => vec![AgentEvent::Usage(usage_from_rate_limit(
            &v["rate_limit_info"],
        ))],
        Some("control_request") if v["request"]["subtype"] == "can_use_tool" => {
            vec![AgentEvent::PermissionRequest {
                id: str_of(&v["request_id"]).unwrap_or_default(),
                tool: str_of(&v["request"]["tool_name"]).unwrap_or_default(),
                input: v["request"]["input"].clone(),
            }]
        }
        // Acknowledgements of our own control requests (e.g. interrupt).
        Some("control_response") => vec![],
        Some("result") => {
            // Failures before the turn starts (e.g. an unknown `--resume` id)
            // only explain themselves in `errors`.
            let errors: Vec<&str> = v["errors"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            let mut events = Vec::new();
            if !errors.is_empty() {
                events.push(AgentEvent::Error {
                    message: errors.join("\n"),
                });
            } else if v["is_error"].as_bool() == Some(true) {
                // Otherwise a failed turn's `result` is its reason (an API error,
                // a limit); on success it is the reply, already shown.
                if let Some(text) = str_of(&v["result"]).filter(|t| !t.trim().is_empty()) {
                    events.push(AgentEvent::Error { message: text });
                }
            }
            // Context use: everything the model saw plus what it wrote in the
            // turn's last call, out of the largest window among the models used.
            // `usage` adds up every API call of the turn; the last call alone is
            // what the context now holds. `iterations` lists the calls.
            let u = v["usage"]["iterations"]
                .as_array()
                .and_then(|calls| calls.last())
                .unwrap_or(&v["usage"]);
            let context_tokens = [
                "input_tokens",
                "cache_creation_input_tokens",
                "cache_read_input_tokens",
                "output_tokens",
            ]
            .iter()
            .map(|k| u[*k].as_u64())
            .try_fold(0u64, |sum, n| n.map(|n| sum + n));
            let context_window = v["modelUsage"]
                .as_object()
                .into_iter()
                .flat_map(|m| m.values())
                .filter_map(|m| m["contextWindow"].as_u64())
                .max();
            // `total_cost_usd` is the conversation's running total, carried
            // across resumes; the per-model costs since the last result are
            // this turn's own.
            // shortcut: falls back to the running total when the field is
            // missing (older CLIs), which over-counts; drop it once unsupported.
            let since_last = v["model_usage_since_last_result"].as_object().map(|m| {
                m.values()
                    .filter_map(|u| u["costUSD"].as_f64())
                    .sum::<f64>()
            });
            events.push(AgentEvent::TurnEnd {
                cost_usd: since_last.or(v["total_cost_usd"].as_f64()),
                is_error: v["is_error"].as_bool().unwrap_or(false),
                duration_ms: v["duration_ms"].as_u64(),
                context_tokens,
                context_window,
            });
            events
        }
        _ => unknown(),
    }
}

/// Iterates the content blocks of an `assistant`/`user` message (empty when
/// the content is a plain string).
fn content_blocks(v: &Value) -> impl Iterator<Item = &Value> {
    v["message"]["content"].as_array().into_iter().flatten()
}

/// Builds a unified diff from Claude's `tool_use_result` (Write/Edit tools).
/// New files have an empty `structuredPatch`, so their content becomes all `+` lines.
fn diff_from_tool_result(r: &Value) -> Option<AgentEvent> {
    let path = PathBuf::from(r["filePath"].as_str()?);
    let mut unified = String::new();
    if r["type"] == "create" {
        let content = r["content"].as_str().unwrap_or_default();
        let lines: Vec<&str> = content.lines().collect();
        unified.push_str(&format!("@@ -0,0 +1,{} @@\n", lines.len()));
        for l in lines {
            unified.push_str(&format!("+{l}\n"));
        }
    } else {
        for h in r["structuredPatch"].as_array()? {
            unified.push_str(&format!(
                "@@ -{},{} +{},{} @@\n",
                h["oldStart"], h["oldLines"], h["newStart"], h["newLines"]
            ));
            for l in h["lines"].as_array().into_iter().flatten() {
                unified.push_str(l.as_str().unwrap_or_default());
                unified.push('\n');
            }
        }
    }
    (!unified.is_empty()).then_some(AgentEvent::Diff { path, unified })
}

/// Reads the five-hour and seven-day windows (utilization 0..1 → percent).
fn usage_from_rate_limit(info: &Value) -> UsageInfo {
    let window = |name: &str| {
        let w = &info["unifiedWindows"][name];
        (
            w["utilization"].as_f64().map(|u| u * 100.0),
            w["resetsAt"]
                .as_i64()
                .and_then(|s| chrono::DateTime::from_timestamp(s, 0)),
        )
    };
    let (five_hour_pct, five_hour_resets_at) = window("five_hour");
    let (seven_day_pct, seven_day_resets_at) = window("seven_day");
    UsageInfo {
        five_hour_pct,
        five_hour_resets_at,
        seven_day_pct,
        seven_day_resets_at,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    const MULTI_TURN: &str = include_str!("../../tests/fixtures/claude/multi_turn.jsonl");
    const RESUME: &str = include_str!("../../tests/fixtures/claude/resume.jsonl");
    const TOOL_USE: &str = include_str!("../../tests/fixtures/claude/tool_use.jsonl");
    const PERM_ALLOW: &str = include_str!("../../tests/fixtures/claude/perm_allow.jsonl");
    const PERM_DENY: &str = include_str!("../../tests/fixtures/claude/perm_deny.jsonl");
    const RESUME_MISSING: &str = include_str!("../../tests/fixtures/claude/resume_missing.jsonl");
    const ALL_FIXTURES: [(&str, &str); 6] = [
        ("multi_turn", MULTI_TURN),
        ("resume", RESUME),
        ("tool_use", TOOL_USE),
        ("perm_allow", PERM_ALLOW),
        ("perm_deny", PERM_DENY),
        ("resume_missing", RESUME_MISSING),
    ];

    #[test]
    fn a_failed_result_without_errors_explains_itself_with_its_text() {
        let line = r#"{"type":"result","subtype":"success","is_error":true,"result":"Weekly limit reached","total_cost_usd":0}"#;
        let events = parse_line(line);
        assert!(
            matches!(&events[0], AgentEvent::Error { message } if message == "Weekly limit reached"),
            "{events:?}"
        );
        // A successful result's text is the reply, already shown: no error.
        let ok = r#"{"type":"result","subtype":"success","is_error":false,"result":"Done"}"#;
        assert!(
            !parse_line(ok)
                .iter()
                .any(|e| matches!(e, AgentEvent::Error { .. }))
        );
    }

    #[test]
    fn result_errors_become_an_error_event() {
        let events = parse_all(RESUME_MISSING);
        assert!(
            matches!(&events[0], AgentEvent::Error { message } if message.contains("No conversation found")),
            "{events:?}"
        );
        assert!(matches!(
            events[1],
            AgentEvent::TurnEnd { is_error: true, .. }
        ));
    }

    /// Parses every line of a fixture into one flat event list.
    fn parse_all(fixture: &str) -> Vec<AgentEvent> {
        fixture.lines().flat_map(parse_line).collect()
    }

    /// The `TurnEnd` costs of a recording, as Nexum sees them.
    fn turn_costs(fixture: &str) -> Vec<f64> {
        parse_all(fixture)
            .iter()
            .filter_map(|e| match e {
                AgentEvent::TurnEnd { cost_usd, .. } => *cost_usd,
                _ => None,
            })
            .collect()
    }

    #[test]
    fn turn_cost_is_per_turn_not_cumulative() {
        let costs = turn_costs(MULTI_TURN);
        assert_eq!(costs.len(), 2);
        assert!((costs[0] - 0.307892).abs() < 1e-9, "{costs:?}");
        assert!((costs[1] - 0.1625562).abs() < 1e-9, "{costs:?}");
    }

    #[test]
    fn a_resumed_conversation_counts_only_its_new_turn() {
        // The CLI's running total carries the earlier process's 0.47 over.
        let costs = turn_costs(RESUME);
        assert!((costs[0] - 0.128462).abs() < 1e-9, "{costs:?}");
    }

    /// Joins text deltas per turn (split at each `TurnEnd`).
    fn texts_per_turn(events: &[AgentEvent]) -> Vec<String> {
        let mut turns = vec![String::new()];
        for e in events {
            match e {
                AgentEvent::TextDelta { text } => turns.last_mut().unwrap().push_str(text),
                AgentEvent::TurnEnd { .. } => turns.push(String::new()),
                _ => {}
            }
        }
        turns.pop();
        turns
    }

    #[test]
    fn build_command_puts_cli_folder_first_on_path() {
        let cli = std::env::temp_dir().join("bin-dir").join("claude");
        let account = AccountRef {
            id: uuid::Uuid::now_v7(),
            client: ClientKind::Claude,
            config_dir: None,
        };
        let cmd = build_command(&cli, &account, Path::new("."), &SpawnOptions::default());
        let path = cmd
            .as_std()
            .get_envs()
            .find(|(k, _)| *k == "PATH")
            .and_then(|(_, v)| v)
            .expect("PATH set on the child");
        let first = std::env::split_paths(path).next();
        assert_eq!(first.as_deref(), cli.parent());
    }

    #[test]
    fn parses_multi_turn_fixture() {
        let events = parse_all(MULTI_TURN);
        match &events[0] {
            AgentEvent::SessionStarted {
                cli_session_id,
                model,
                ..
            } => {
                assert!(!cli_session_id.is_empty());
                assert_eq!(model.as_deref(), Some("claude-opus-5-5"));
            }
            other => panic!("first event should be SessionStarted, got {other:?}"),
        }
        let turns = texts_per_turn(&events);
        assert_eq!(turns.len(), 2);
        assert!(turns[0].to_lowercase().contains("one"), "{turns:?}");
        assert!(turns[1].to_lowercase().contains("two"), "{turns:?}");
    }

    #[test]
    fn parses_resume_fixture() {
        let events = parse_all(RESUME);
        assert_eq!(texts_per_turn(&events), vec!["one".to_string()]);
    }

    #[test]
    fn parses_tool_use_fixture() {
        let events = parse_all(TOOL_USE);
        let call = events
            .iter()
            .find_map(|e| match e {
                AgentEvent::ToolCall { id, name, input } if name == "Write" => {
                    Some((id.clone(), input.clone()))
                }
                _ => None,
            })
            .expect("a Write tool call");
        assert_eq!(call.1["content"], "hi");
        assert!(events.iter().any(
            |e| matches!(e, AgentEvent::ToolResult { id, is_error: false, .. } if *id == call.0)
        ));
        let diff = events
            .iter()
            .find_map(|e| match e {
                AgentEvent::Diff { path, unified } => Some((path.clone(), unified.clone())),
                _ => None,
            })
            .expect("a Diff for the new file");
        assert!(diff.0.ends_with("hello.txt"));
        assert!(diff.1.contains("+hi"), "{}", diff.1);
    }

    #[test]
    fn parses_permission_request() {
        let req = parse_all(PERM_ALLOW)
            .into_iter()
            .find_map(|e| match e {
                AgentEvent::PermissionRequest { id, tool, input } => Some((id, tool, input)),
                _ => None,
            })
            .expect("a PermissionRequest");
        assert!(!req.0.is_empty());
        assert_eq!(req.1, "Write");
        assert_eq!(req.2["content"], "ok");
        assert!(req.2["file_path"].as_str().unwrap().ends_with("perm.txt"));
    }

    #[test]
    fn permission_responses_match_cli_protocol() {
        let input = serde_json::json!({"file_path": "/PROJECT/perm.txt", "content": "ok"});
        for decision in [PermissionDecision::Allow, PermissionDecision::AlwaysAllow] {
            let line = encode_permission_response("r1", decision, &input);
            assert!(line.ends_with('\n') && line.matches('\n').count() == 1);
            let v: Value = serde_json::from_str(line.trim_end()).unwrap();
            assert_eq!(v["type"], "control_response");
            assert_eq!(v["response"]["subtype"], "success");
            assert_eq!(v["response"]["request_id"], "r1");
            assert_eq!(v["response"]["response"]["behavior"], "allow");
            assert_eq!(v["response"]["response"]["updatedInput"], input);
        }
        let v: Value = serde_json::from_str(
            encode_permission_response("r2", PermissionDecision::Deny, &input).trim_end(),
        )
        .unwrap();
        assert_eq!(v["response"]["response"]["behavior"], "deny");
        assert!(
            v["response"]["response"]["message"]
                .as_str()
                .is_some_and(|m| !m.is_empty())
        );
    }

    #[test]
    fn deny_fixture_records_the_denial() {
        // After a deny, the turn still ends normally (the agent explains it could not proceed).
        let events = parse_all(PERM_DENY);
        assert!(
            events
                .iter()
                .any(|e| matches!(e, AgentEvent::PermissionRequest { .. }))
        );
        assert!(matches!(events.last(), Some(AgentEvent::TurnEnd { .. })));
    }

    #[test]
    fn parses_rate_limits() {
        let usage = parse_all(MULTI_TURN)
            .into_iter()
            .find_map(|e| match e {
                AgentEvent::Usage(u) => Some(u),
                _ => None,
            })
            .expect("a Usage event");
        assert!((usage.five_hour_pct.unwrap() - 11.0).abs() < 1e-9);
        assert!((usage.seven_day_pct.unwrap() - 51.0).abs() < 1e-9);
        assert_eq!(
            usage.five_hour_resets_at.unwrap().timestamp(),
            1_796_568_600
        );
        assert_eq!(
            usage.seven_day_resets_at.unwrap().timestamp(),
            1_796_986_800
        );
    }

    #[test]
    fn rate_limits_tolerate_missing_windows() {
        let events =
            parse_line(r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}"#);
        assert_eq!(events, vec![AgentEvent::Usage(UsageInfo::default())]);
    }

    #[test]
    fn init_reports_the_chat_commands_and_which_are_skills() {
        let line = r#"{"type":"system","subtype":"init","session_id":"s","model":"m",
            "slash_commands":["recap","review:go","compact"],
            "terminal_slash_commands":["config"],"skills":["review:go"]}"#
            .replace('\n', "");
        assert_eq!(
            parse_line(&line),
            vec![AgentEvent::SessionStarted {
                cli_session_id: "s".into(),
                model: Some("m".into()),
                commands: vec!["recap".into(), "review:go".into(), "compact".into()],
                skills: vec!["review:go".into()],
                models: vec![],
                modes: vec![],
            }]
        );
    }

    #[test]
    fn parse_line_tolerates_unknown_and_garbage() {
        assert!(matches!(
            parse_line("not json").as_slice(),
            [AgentEvent::Unknown { .. }]
        ));
        assert!(matches!(
            parse_line(r#"{"type":"future_thing"}"#).as_slice(),
            [AgentEvent::Unknown { .. }]
        ));
        assert!(parse_line("").is_empty());
        // Known events that carry nothing for the UI are skipped, not Unknown.
        assert!(
            parse_line(r#"{"type":"system","subtype":"status","status":"requesting"}"#).is_empty()
        );
    }

    #[test]
    fn turn_end_carries_duration_and_context() {
        let first = parse_all(MULTI_TURN)
            .into_iter()
            .find(|e| matches!(e, AgentEvent::TurnEnd { .. }))
            .unwrap();
        let AgentEvent::TurnEnd {
            duration_ms,
            context_tokens,
            context_window,
            ..
        } = first
        else {
            unreachable!()
        };
        assert_eq!(duration_ms, Some(2313));
        assert_eq!(context_tokens, Some(2 + 38478 + 3));
        assert_eq!(context_window, Some(1_000_000));
    }

    #[test]
    fn context_counts_only_the_last_call_of_a_tool_turn() {
        // perm_allow's turn makes several API calls; the totals add them all up.
        let context = parse_all(PERM_ALLOW).into_iter().find_map(|e| match e {
            AgentEvent::TurnEnd { context_tokens, .. } => Some(context_tokens),
            _ => None,
        });
        assert_eq!(context, Some(Some(2 + 8943 + 44705 + 48)));
    }

    #[test]
    fn turn_end_from_1a_row_still_parses() {
        let e: AgentEvent =
            serde_json::from_str(r#"{"type":"turn_end","cost_usd":null,"is_error":false}"#)
                .unwrap();
        assert!(matches!(
            e,
            AgentEvent::TurnEnd {
                duration_ms: None,
                context_tokens: None,
                context_window: None,
                ..
            }
        ));
    }

    #[test]
    fn build_args_includes_effort_and_mode() {
        let args: Vec<String> = build_args(&SpawnOptions {
            effort: Some("high".into()),
            permission_mode: Some("plan".into()),
            ..Default::default()
        })
        .iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
        let pair = |flag: &str, v: &str| args.windows(2).any(|w| w[0] == flag && w[1] == v);
        assert!(pair("--effort", "high"), "{args:?}");
        assert!(pair("--permission-mode", "plan"), "{args:?}");
    }

    #[test]
    fn build_args_defaults_effort_to_medium() {
        let args: Vec<String> = build_args(&SpawnOptions::default())
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(
            args.windows(2)
                .any(|w| w[0] == "--effort" && w[1] == "medium"),
            "{args:?}"
        );
    }

    #[test]
    fn cli_launch_uses_session_id_when_new() {
        let text = |v: Vec<OsString>| -> Vec<String> {
            v.iter().map(|a| a.to_string_lossy().into_owned()).collect()
        };
        assert_eq!(
            text(interactive_args(&SpawnOptions::default(), Some("u-1"))),
            ["--session-id", "u-1", "--effort", "medium"]
        );
        let opts = SpawnOptions {
            resume: Some("c-9".into()),
            model: Some("opus".into()),
            effort: Some("high".into()),
            permission_mode: Some("plan".into()),
            ..Default::default()
        };
        assert_eq!(
            text(interactive_args(&opts, Some("ignored"))),
            [
                "--resume",
                "c-9",
                "--model",
                "opus",
                "--effort",
                "high",
                "--permission-mode",
                "plan"
            ]
        );
    }

    #[test]
    fn one_shot_args_use_print_mode_and_text() {
        assert_eq!(
            one_shot_args("Write it"),
            ["-p", "Write it", "--output-format", "text"].map(OsString::from)
        );
    }

    #[test]
    fn a_fork_resumes_with_fork_session() {
        let opts = SpawnOptions {
            resume: Some("abc".into()),
            fork: true,
            ..Default::default()
        };
        assert!(build_args(&opts).contains(&OsString::from("--fork-session")));
        let i = interactive_args(&opts, Some("new"));
        let s: Vec<_> = i.iter().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(s[..2], ["--resume", "abc"]);
        assert_eq!(s[s.len() - 3..], ["--fork-session", "--session-id", "new"]);
        let plain = SpawnOptions {
            resume: Some("abc".into()),
            ..Default::default()
        };
        assert!(!build_args(&plain).contains(&OsString::from("--fork-session")));
    }

    #[test]
    fn build_args_includes_resume() {
        let args = build_args(&SpawnOptions {
            resume: Some("abc".into()),
            ..Default::default()
        });
        let args: Vec<_> = args
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        for flag in [
            "-p",
            "--input-format",
            "--output-format",
            "--verbose",
            "--include-partial-messages",
        ] {
            assert!(
                args.contains(&flag.to_string()),
                "{flag} missing in {args:?}"
            );
        }
        let p = args
            .iter()
            .position(|a| a == "--permission-prompt-tool")
            .unwrap();
        assert_eq!(args[p + 1], "stdio");
        let i = args.iter().position(|a| a == "--resume").expect("--resume");
        assert_eq!(args[i + 1], "abc");
    }

    #[test]
    fn spawn_args_keep_paths_with_spaces_intact() {
        let config = PathBuf::from("/data/Application Support/nexum/accounts/a b");
        let project = PathBuf::from("/work/Código/mi app");
        let account = AccountRef {
            id: Uuid::now_v7(),
            client: ClientKind::Claude,
            config_dir: Some(config.clone()),
        };
        let cmd = build_command(
            Path::new("/bin/claude"),
            &account,
            &project,
            &SpawnOptions::default(),
        );
        let std = cmd.as_std();
        assert_eq!(std.get_current_dir(), Some(project.as_path()));
        let env: Vec<_> = std.get_envs().collect();
        assert!(env.contains(&(
            std::ffi::OsStr::new("CLAUDE_CONFIG_DIR"),
            Some(config.as_os_str())
        )));
    }

    #[test]
    fn default_account_sets_no_config_dir() {
        let account = AccountRef {
            id: Uuid::now_v7(),
            client: ClientKind::Claude,
            config_dir: None,
        };
        let cmd = build_command(
            Path::new("/bin/claude"),
            &account,
            Path::new("/p"),
            &SpawnOptions::default(),
        );
        assert!(
            cmd.as_std()
                .get_envs()
                .all(|(k, _)| k != "CLAUDE_CONFIG_DIR")
        );
    }

    #[test]
    fn encode_user_message_is_one_json_line() {
        let line = encode_user_message("hola \"mundo\"\nsegunda");
        assert!(line.ends_with('\n'));
        assert_eq!(line.matches('\n').count(), 1);
        let v: serde_json::Value = serde_json::from_str(line.trim_end()).unwrap();
        assert_eq!(v["type"], "user");
        assert_eq!(v["message"]["content"], "hola \"mundo\"\nsegunda");
    }

    #[test]
    fn user_message_with_image_pdf_and_md_blocks() {
        let t = tempfile::tempdir().unwrap();
        let (png, pdf, md) = (
            t.path().join("a.png"),
            t.path().join("b.pdf"),
            t.path().join("c.md"),
        );
        std::fs::write(&png, [1u8, 2, 3]).unwrap();
        std::fs::write(&pdf, b"%PDF").unwrap();
        std::fs::write(&md, "# hi").unwrap();
        let line = encode_user_message_with("look", &[png, pdf, md]).unwrap();
        let v: serde_json::Value = serde_json::from_str(line.trim_end()).unwrap();
        assert_eq!(
            v["message"]["content"],
            serde_json::json!([
                {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AQID"}},
                {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": "JVBERg=="}},
                {"type": "document", "source": {"type": "text", "media_type": "text/plain", "data": "# hi"}, "title": "c.md"},
                {"type": "text", "text": "look"}
            ])
        );
        // Attachments alone: no empty text block (the API refuses one).
        let line = encode_user_message_with("", &[t.path().join("c.md")]).unwrap();
        let v: serde_json::Value = serde_json::from_str(line.trim_end()).unwrap();
        assert_eq!(v["message"]["content"].as_array().unwrap().len(), 1);
        // No attachments: the plain string content, as before.
        assert_eq!(
            encode_user_message_with("hi", &[]).unwrap(),
            encode_user_message("hi")
        );
    }

    #[test]
    fn fixtures_contain_no_personal_data() {
        let email = regex_lite_email();
        for (name, f) in ALL_FIXTURES {
            for bad in ["/Users/", "/home/", "C:\\\\Users", "/private/tmp/"] {
                assert!(!f.contains(bad), "{name} contains {bad}");
            }
            assert!(!email(f), "{name} contains an email address");
        }
    }

    /// Minimal email detector (avoids a regex dependency for one test):
    /// any `x@y.z` where the parts are alphanumeric-ish.
    fn regex_lite_email() -> impl Fn(&str) -> bool {
        |s: &str| {
            s.match_indices('@').any(|(i, _)| {
                let before = s[..i]
                    .chars()
                    .next_back()
                    .is_some_and(|c| c.is_alphanumeric());
                let after: String = s[i + 1..]
                    .chars()
                    .take_while(|c| c.is_alphanumeric() || *c == '.' || *c == '-')
                    .collect();
                before && after.contains('.') && !after.starts_with("example.com")
            })
        }
    }
}
