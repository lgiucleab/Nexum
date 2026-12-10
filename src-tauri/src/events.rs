//! Normalized events. Every CLI speaks its own output format; adapters
//! translate it into these types so the rest of Nexum (UI, storage, usage)
//! never depends on a particular CLI.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// One thing that happened in an agent session, in CLI-independent form.
/// Serialized with a `type` tag (e.g. `{"type":"text_delta","text":"hi"}`)
/// because the frontend and the `messages` table consume it as JSON.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentEvent {
    /// The CLI started (or resumed) a conversation; `cli_session_id` is what `--resume` needs.
    SessionStarted {
        cli_session_id: String,
        model: Option<String>,
        /// The `/` commands that work in chat (not the terminal-only ones), by name.
        #[serde(default)]
        commands: Vec<String>,
        /// Which of `commands` are skills.
        #[serde(default)]
        skills: Vec<String>,
        /// Models the CLI offers for this session (OpenCode); empty = Nexum's own list.
        #[serde(default)]
        models: Vec<String>,
        /// The CLI's own modes, such as OpenCode's `build` and `plan`.
        #[serde(default)]
        modes: Vec<String>,
    },
    /// A chunk of assistant text, streamed as it is generated.
    TextDelta { text: String },
    /// The agent decided to call a tool.
    ToolCall {
        id: String,
        name: String,
        input: serde_json::Value,
    },
    /// The result of an earlier tool call (matched by `id`).
    ToolResult {
        id: String,
        output: serde_json::Value,
        is_error: bool,
    },
    /// A file change, as a unified diff.
    Diff { path: PathBuf, unified: String },
    /// The CLI asks whether a tool may run; answered with `AgentSession::answer_permission`.
    PermissionRequest {
        id: String,
        tool: String,
        input: serde_json::Value,
    },
    /// Latest known limits for the account.
    Usage(UsageInfo),
    /// The assistant finished its turn.
    TurnEnd {
        cost_usd: Option<f64>,
        is_error: bool,
        /// How long the turn took, as the CLI measured it. The defaults keep
        /// rows stored before these fields existed readable.
        #[serde(default)]
        duration_ms: Option<u64>,
        /// Tokens the conversation now fills in the model's context window.
        #[serde(default)]
        context_tokens: Option<u64>,
        /// The model's context window size.
        #[serde(default)]
        context_window: Option<u64>,
    },
    /// The CLI process ended (crash, expired login, normal exit). No more
    /// events follow for this session.
    Exited { code: Option<i32> },
    /// Something went wrong (CLI stderr, crash, protocol problem).
    Error { message: String },
    /// What the user sent. Produced by Nexum (not the CLI) so the stored
    /// history holds both sides of the conversation.
    UserMessage {
        text: String,
        /// Files sent with it (copies in Nexum's data folder).
        #[serde(default)]
        attachments: Vec<crate::attachments::AttachmentRef>,
        /// The team agent it was handed over from; `None` = the owner wrote it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<crate::teams::Role>,
    },
    /// How a permission request was answered; `automatic` when an "always
    /// allow" rule answered it. Produced by Nexum, stored in the history.
    PermissionAnswered {
        id: String,
        decision: PermissionDecision,
        automatic: bool,
    },
    /// The session was opened in the CLI view: from here the conversation
    /// goes on in the real CLI, so the chat shows a divider instead of turns.
    /// Produced by Nexum, stored in the history.
    CliView,
    /// A line the adapter does not understand yet. Kept instead of dropped so a
    /// CLI upgrade that adds new event types never breaks a session.
    Unknown { raw: String },
}

/// Rate-limit windows reported by the CLI. Every field is optional because
/// not every client (or every CLI version) reports every window.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct UsageInfo {
    pub five_hour_pct: Option<f64>,
    pub five_hour_resets_at: Option<DateTime<Utc>>,
    pub seven_day_pct: Option<f64>,
    pub seven_day_resets_at: Option<DateTime<Utc>>,
}

/// The user's answer to a permission request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionDecision {
    Allow,
    Deny,
    /// Allow now and remember it for this project (persistence arrives in phase 1).
    AlwaysAllow,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_event_round_trips_json() {
        let events = vec![
            AgentEvent::TextDelta { text: "hi".into() },
            AgentEvent::ToolCall {
                id: "t1".into(),
                name: "Write".into(),
                input: serde_json::json!({"file_path": "a.txt"}),
            },
            AgentEvent::Usage(UsageInfo {
                five_hour_pct: Some(12.5),
                ..Default::default()
            }),
            AgentEvent::TurnEnd {
                cost_usd: None,
                is_error: false,
                duration_ms: Some(1),
                context_tokens: None,
                context_window: None,
            },
        ];
        for e in events {
            let json = serde_json::to_string(&e).unwrap();
            assert_eq!(serde_json::from_str::<AgentEvent>(&json).unwrap(), e);
        }
        let json = serde_json::to_string(&AgentEvent::TextDelta { text: "hi".into() }).unwrap();
        assert!(json.contains(r#""type":"text_delta""#), "{json}");
    }
}
