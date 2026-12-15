//! OpenCode chat adapter: runs `opencode acp` in the project folder (with the
//! account's isolated `XDG_*` folders) and talks ACP to it through
//! [`AcpClient`]. One process holds the whole conversation; a restart resumes
//! it with `session/load`. Nexum never reads OpenCode's auth files: sign-in is
//! the CLI's own, in the built-in terminal.

use super::acp::{AcpClient, AcpError};
use super::{
    AccountRef, AdapterError, AgentAdapter, AgentSession, Capabilities, ClientKind, SpawnOptions,
    Spawned, discovery,
};
use crate::events::{AgentEvent, PermissionDecision, UsageInfo};
use crate::process::{RunError, output_within, spawn_tree};
use async_trait::async_trait;
use process_wrap::tokio::*;
use serde_json::{Value, json};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::mpsc;

/// How long a one-shot `opencode run` may take (Hand off summaries, commit messages).
const ONE_SHOT_TIMEOUT: Duration = Duration::from_secs(120);

/// Launches OpenCode sessions.
#[derive(Debug, Clone, Default)]
pub struct OpenCodeAdapter {
    /// Explicit path to the `opencode` executable; `None` = discovery.
    pub cli_override: Option<PathBuf>,
    /// Extra environment for the child process (used by tests; never credentials).
    pub extra_env: Vec<(OsString, OsString)>,
}

impl OpenCodeAdapter {
    /// The CLI path and the environment every OpenCode run gets.
    fn cli_and_env(
        &self,
        account: &AccountRef,
    ) -> Result<(PathBuf, Vec<(OsString, OsString)>), AdapterError> {
        let cli = discovery::find_cli(ClientKind::OpenCode, self.cli_override.as_deref())
            .ok_or(AdapterError::CliNotFound(ClientKind::OpenCode))?;
        let mut env =
            discovery::account_env(ClientKind::OpenCode, &cli, account.config_dir.as_deref());
        env.extend(self.extra_env.iter().cloned());
        Ok((cli, env))
    }
}

/// Turns an ACP failure into the adapter's error type.
fn acp_err(e: AcpError) -> AdapterError {
    AdapterError::Protocol(e.to_string())
}

/// The `value`s of the session's config option `id` (`model` or `mode`).
fn option_values(result: &Value, id: &str) -> (Option<String>, Vec<String>) {
    let option = result["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|o| o["id"] == id);
    let Some(o) = option else {
        return (None, vec![]);
    };
    let values = o["options"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v["value"].as_str().map(String::from))
        .collect();
    (o["currentValue"].as_str().map(String::from), values)
}

#[async_trait]
impl AgentAdapter for OpenCodeAdapter {
    fn supports(&self) -> Capabilities {
        Capabilities {
            chat: true,
            permissions: true,
            // OpenCode has no 5-hour or weekly windows; it reports cost instead.
            usage: false,
            resume: true,
            terminal_only: false,
        }
    }

    fn interactive(
        &self,
        account: &AccountRef,
        options: &SpawnOptions,
        _new_id: Option<&str>,
    ) -> Result<crate::accounts::claude::LaunchSpec, AdapterError> {
        let (program, env) = self.cli_and_env(account)?;
        let mut args: Vec<OsString> = Vec::new();
        // OpenCode picks its own ids, so a new chat can't start under `new_id`.
        if let Some(id) = &options.resume {
            args.extend(["--session".into(), id.into()]);
        }
        if let Some(m) = &options.model {
            args.extend(["--model".into(), m.into()]);
        }
        Ok(crate::accounts::claude::LaunchSpec { program, args, env })
    }

    async fn one_shot(
        &self,
        account: &AccountRef,
        dir: &Path,
        prompt: &str,
        stdin: &str,
    ) -> Result<String, AdapterError> {
        let (cli, env) = self.cli_and_env(account)?;
        let mut cmd = tokio::process::Command::new(&cli);
        cmd.args(["run", "--format", "json", prompt])
            .current_dir(dir)
            .envs(env);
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
        Ok(join_text_parts(&String::from_utf8_lossy(&out.stdout)))
    }

    async fn spawn(
        &self,
        account: &AccountRef,
        project_dir: &Path,
        options: SpawnOptions,
    ) -> Result<Spawned, AdapterError> {
        let (cli, env) = self.cli_and_env(account)?;
        let mut cmd = tokio::process::Command::new(&cli);
        cmd.arg("acp")
            .current_dir(project_dir)
            .envs(env)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        let mut child = spawn_tree(cmd).map_err(|e| AdapterError::Spawn(e.to_string()))?;
        let stdin = child.stdin().take().expect("stdin is piped");
        let stdout = child.stdout().take().expect("stdout is piped");
        let stderr = child.stderr().take().expect("stderr is piped");
        let child: SharedChild = Arc::new(tokio::sync::Mutex::new(child));

        let (tx, rx) = mpsc::channel(256);
        let (client, reader) = AcpClient::start(stdin, stdout, tx.clone());
        // When stdout closes the CLI is gone: report its exit so the UI never waits.
        let (exit_tx, exit_child) = (tx.clone(), child.clone());
        tokio::spawn(async move {
            let _ = reader.await;
            let code = exit_code(&exit_child).await;
            let _ = exit_tx.send(AgentEvent::Exited { code }).await;
        });
        // stderr → Error events only for real errors: OpenCode logs freely there.
        let err_tx = tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.contains("ERROR") {
                    let _ = err_tx.send(AgentEvent::Error { message: line }).await;
                }
            }
        });

        let cwd = project_dir.to_string_lossy().to_string();
        let setup = async {
            client
                .request(
                    "initialize",
                    json!({"protocolVersion": 1, "clientCapabilities": {
                        "fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false}}),
                )
                .await?;
            let mut resumed = None;
            if let Some(id) = &options.resume {
                // The replayed history is already in Nexum's own store.
                client.set_replaying(true);
                let loaded = client
                    .request(
                        "session/load",
                        json!({"sessionId": id, "cwd": cwd, "mcpServers": []}),
                    )
                    .await;
                client.set_replaying(false);
                match loaded {
                    Ok(result) => resumed = Some((id.clone(), result)),
                    // Gone (deleted, other machine): say so and start a new conversation.
                    Err(AcpError::Rpc { message, .. }) => {
                        let _ = tx.send(AgentEvent::Error { message }).await;
                    }
                    Err(e) => return Err(e),
                }
            }
            let (id, result) = match resumed {
                Some(r) => r,
                None => {
                    let r = client
                        .request("session/new", json!({"cwd": cwd, "mcpServers": []}))
                        .await?;
                    (r["sessionId"].as_str().unwrap_or_default().to_string(), r)
                }
            };
            Ok::<_, AcpError>((id, result))
        };
        let (session_id, result) = match setup.await {
            Ok(v) => v,
            Err(e) => {
                let _ = child.lock().await.start_kill();
                return Err(acp_err(e));
            }
        };
        let (mut model, models) = option_values(&result, "model");
        let (_, modes) = option_values(&result, "mode");
        let offered = [
            ("model", &options.model, &models),
            ("mode", &options.permission_mode, &modes),
        ];
        for (config, value, values) in offered {
            // Values OpenCode doesn't offer (Claude's, kept by a draft that
            // switched accounts) would only fail: OpenCode's default stays.
            let Some(value) = value.as_ref().filter(|v| values.contains(v)) else {
                continue;
            };
            let set = client
                .request(
                    "session/set_config_option",
                    json!({"sessionId": session_id, "configId": config, "value": value}),
                )
                .await;
            match set {
                Ok(_) if config == "model" => model = Some(value.clone()),
                Ok(_) => {}
                // Keep the session: it still works with OpenCode's default.
                Err(e) => {
                    let message = format!("OpenCode did not accept {config} {value}: {e}");
                    let _ = tx.send(AgentEvent::Error { message }).await;
                }
            }
        }
        let started = AgentEvent::SessionStarted {
            cli_session_id: session_id.clone(),
            model,
            commands: client.commands(),
            skills: vec![],
            models,
            modes,
        };
        // A command list announced later re-sends this, with the commands in it.
        client.set_started(started.clone());
        let _ = tx.send(started).await;

        Ok(Spawned {
            session: Box::new(OpenCodeSession {
                child,
                client,
                session_id,
                events: tx,
            }),
            events: rx,
        })
    }
}

/// Percent-encodes a file name for a URI: unreserved characters stay, every
/// other byte (spaces, `#`, `?`, non-ASCII) becomes `%XX`.
fn percent_encode(name: &str) -> String {
    name.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// ACP prompt blocks for attachments: images as `image`, Markdown as an
/// embedded text `resource`, PDFs as a `resource` blob. Whether the model can
/// read an image or PDF is up to the model; it says so when it can't.
fn prompt_blocks(attachments: &[PathBuf]) -> std::io::Result<Vec<Value>> {
    use base64::Engine;
    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
    attachments
        .iter()
        .map(|path| {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default();
            let mime = crate::attachments::mime_of(name).unwrap_or("application/octet-stream");
            let bytes = crate::sealed::read(path)?;
            // Only the name goes in the uri: the copy's local path means nothing to the model.
            let uri = format!("file:///{}", percent_encode(name));
            Ok(match mime {
                "text/markdown" => json!({"type": "resource", "resource": {"uri": uri,
                    "mimeType": mime, "text": String::from_utf8_lossy(&bytes)}}),
                "application/pdf" => json!({"type": "resource", "resource": {"uri": uri,
                    "mimeType": mime, "blob": b64(&bytes)}}),
                _ => json!({"type": "image", "mimeType": mime, "data": b64(&bytes)}),
            })
        })
        .collect()
}

/// Joins the `text` parts of `opencode run --format json` output.
pub fn join_text_parts(stdout: &str) -> String {
    stdout
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|v| v["type"] == "text")
        .filter_map(|v| v["part"]["text"].as_str().map(String::from))
        .collect::<String>()
        .replace("\r\n", "\n")
        .trim()
        .to_string()
}

/// The CLI process (and everything it starts), shared with the exit watcher.
type SharedChild = Arc<tokio::sync::Mutex<Box<dyn ChildWrapper>>>;

/// Waits (up to 10 s) for the CLI to be reaped and returns its exit code.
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

/// One running `opencode acp` process with one open session.
pub struct OpenCodeSession {
    child: SharedChild,
    client: AcpClient,
    session_id: String,
    events: mpsc::Sender<AgentEvent>,
}

#[async_trait]
impl AgentSession for OpenCodeSession {
    async fn send_message(
        &mut self,
        text: &str,
        attachments: &[PathBuf],
    ) -> Result<(), AdapterError> {
        let mut prompt = prompt_blocks(attachments)?;
        // A message may be attachments alone: no empty text block then.
        if !text.is_empty() {
            prompt.push(json!({"type": "text", "text": text}));
        }
        let (client, tx) = (self.client.clone(), self.events.clone());
        let params = json!({"sessionId": self.session_id, "prompt": prompt});
        // The prompt's reply only comes when the turn ends; the events stream meanwhile.
        tokio::spawn(async move {
            let started = Instant::now();
            // usage_update carries the conversation's running cost: a turn's own
            // cost is the difference (Limits sums turns, so totals would double).
            let before = client.usage().cost.unwrap_or(0.0);
            let result = client.request("session/prompt", params).await;
            let usage = client.usage();
            let is_error = match result {
                Ok(_) => false,
                // The process is gone (crash or Stop): Exited ends the turn, so the
                // service records a crash as an error and a Stop as a stop.
                Err(AcpError::Closed) => return,
                Err(e) => {
                    let _ = tx
                        .send(AgentEvent::Error {
                            message: e.to_string(),
                        })
                        .await;
                    true
                }
            };
            let _ = tx
                .send(AgentEvent::TurnEnd {
                    cost_usd: usage.cost.map(|after| (after - before).max(0.0)),
                    is_error,
                    duration_ms: Some(started.elapsed().as_millis() as u64),
                    context_tokens: usage.used,
                    context_window: usage.size,
                })
                .await;
        });
        Ok(())
    }

    async fn answer_permission(
        &mut self,
        id: &str,
        decision: PermissionDecision,
    ) -> Result<(), AdapterError> {
        self.client
            .answer_permission(id, decision)
            .await
            .map_err(acp_err)
    }

    fn usage(&self) -> Option<UsageInfo> {
        None
    }

    async fn interrupt(&mut self) -> Result<(), AdapterError> {
        self.client.cancel_permissions().await.map_err(acp_err)?;
        self.client
            .notify("session/cancel", json!({"sessionId": self.session_id}))
            .await
            .map_err(acp_err)
    }

    async fn shutdown(&mut self) -> Result<(), AdapterError> {
        let _ = self.interrupt().await;
        // Closing stdin asks the agent to exit; then the whole tree goes, so
        // servers the agent started don't outlive it.
        self.client.close().await;
        let mut child = self.child.lock().await;
        let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;
        let _ = child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;
        Ok(())
    }
}
