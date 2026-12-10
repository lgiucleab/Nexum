//! What a phone may ask and what the desktop answers. `handle` turns one
//! opened phone message into the replies to seal and send back; it runs
//! everything through a `Desk`, so it is tested without a real session
//! service. `for_phone` shapes a live event for the phone: no attachment
//! paths, and tool output trimmed (the full version stays on the computer).

use async_trait::async_trait;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::events::{AgentEvent, PermissionDecision};

/// Most history events sent when the phone opens a session.
pub const HISTORY_MAX: usize = 200;
/// Longest tool output string sent to the phone, in characters.
pub const OUTPUT_MAX: usize = 2000;

/// The desktop as the phone sees it.
#[async_trait]
pub trait Desk: Send + Sync {
    /// Every session the phone may control, as `sessions` list entries.
    fn sessions(&self) -> Vec<Value>;
    /// A session's stored events, oldest first.
    fn history(&self, id: Uuid) -> Vec<AgentEvent>;
    /// Sends `text` in session `id`; errors are `ApiError` codes.
    async fn send(&self, id: Uuid, text: String) -> Result<(), String>;
    /// Answers permission request `request` of session `id`.
    async fn answer(
        &self,
        id: Uuid,
        request: String,
        decision: PermissionDecision,
    ) -> Result<(), String>;
}

/// The replies to one phone message. Unknown or malformed messages get none.
pub async fn handle(desk: &dyn Desk, msg: &Value) -> Vec<Value> {
    let id = || {
        msg.get("id")?
            .as_str()
            .and_then(|s| Uuid::parse_str(s).ok())
    };
    let error = |code: String| vec![json!({"type": "error", "code": code})];
    match msg.get("type").and_then(Value::as_str) {
        Some("sessions") => vec![json!({"type": "sessions", "sessions": desk.sessions()})],
        Some("history") => {
            let Some(id) = id() else { return vec![] };
            let all = desk.history(id);
            let tail = &all[all.len().saturating_sub(HISTORY_MAX)..];
            let events: Vec<Value> = tail.iter().map(for_phone).collect();
            vec![json!({"type": "history", "id": id, "events": events})]
        }
        Some("send") => {
            let (Some(id), Some(text)) = (id(), msg.get("text").and_then(Value::as_str)) else {
                return vec![];
            };
            match desk.send(id, text.to_string()).await {
                Ok(()) => vec![],
                Err(code) => error(code),
            }
        }
        Some("answer") => {
            let request = msg.get("requestId").and_then(Value::as_str);
            let decision = msg
                .get("decision")
                .and_then(|d| serde_json::from_value::<PermissionDecision>(d.clone()).ok());
            let (Some(id), Some(request), Some(decision)) = (id(), request, decision) else {
                return vec![];
            };
            match desk.answer(id, request.to_string(), decision).await {
                Ok(()) => vec![],
                Err(code) => error(code),
            }
        }
        _ => vec![],
    }
}

/// `event` as the phone gets it.
pub fn for_phone(event: &AgentEvent) -> Value {
    let mut v = serde_json::to_value(event).unwrap_or(Value::Null);
    match event {
        AgentEvent::UserMessage { .. } => v["attachments"] = json!([]),
        AgentEvent::ToolResult { .. } => trim_strings(&mut v["output"]),
        _ => {}
    }
    v
}

/// Cuts every string inside `v` to `OUTPUT_MAX` characters, adding `…`.
fn trim_strings(v: &mut Value) {
    match v {
        Value::String(s) if s.chars().count() > OUTPUT_MAX => {
            *s = s.chars().take(OUTPUT_MAX).collect::<String>() + "…";
        }
        Value::Array(a) => a.iter_mut().for_each(trim_strings),
        Value::Object(o) => o.values_mut().for_each(trim_strings),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::attachments::AttachmentRef;
    use std::sync::Mutex;

    /// A desk with fixed sessions and history that records what it was asked.
    #[derive(Default)]
    struct Fake {
        history: Vec<AgentEvent>,
        sent: Mutex<Vec<(Uuid, String)>>,
        answered: Mutex<Vec<(Uuid, String, PermissionDecision)>>,
        fail: Option<String>,
    }

    #[async_trait]
    impl Desk for Fake {
        fn sessions(&self) -> Vec<Value> {
            vec![json!({"id": "x", "title": "T"})]
        }
        fn history(&self, _: Uuid) -> Vec<AgentEvent> {
            self.history.clone()
        }
        async fn send(&self, id: Uuid, text: String) -> Result<(), String> {
            self.sent.lock().unwrap().push((id, text));
            self.fail.clone().map_or(Ok(()), Err)
        }
        async fn answer(&self, id: Uuid, r: String, d: PermissionDecision) -> Result<(), String> {
            self.answered.lock().unwrap().push((id, r, d));
            self.fail.clone().map_or(Ok(()), Err)
        }
    }

    const ID: &str = "00000000-0000-0000-0000-0000000000aa";

    #[tokio::test]
    async fn sessions_request_lists_sessions() {
        let out = handle(&Fake::default(), &json!({"type": "sessions"})).await;
        assert_eq!(
            out,
            vec![json!({"type": "sessions", "sessions": [{"id": "x", "title": "T"}]})]
        );
    }

    #[tokio::test]
    async fn send_runs_and_errors_come_back_as_codes() {
        let ok = Fake::default();
        assert!(
            handle(&ok, &json!({"type": "send", "id": ID, "text": "hi"}))
                .await
                .is_empty()
        );
        assert_eq!(ok.sent.lock().unwrap()[0].1, "hi");
        let busy = Fake {
            fail: Some("session.busy".into()),
            ..Default::default()
        };
        let out = handle(&busy, &json!({"type": "send", "id": ID, "text": "hi"})).await;
        assert_eq!(out, vec![json!({"type": "error", "code": "session.busy"})]);
    }

    #[tokio::test]
    async fn answer_passes_the_decision() {
        let f = Fake::default();
        let msg =
            json!({"type": "answer", "id": ID, "requestId": "r1", "decision": "always_allow"});
        assert!(handle(&f, &msg).await.is_empty());
        let got = f.answered.lock().unwrap();
        assert_eq!(
            (got[0].1.as_str(), got[0].2),
            ("r1", PermissionDecision::AlwaysAllow)
        );
    }

    #[tokio::test]
    async fn unknown_messages_are_ignored() {
        let f = Fake::default();
        for m in [
            json!({"type": "rm -rf"}),
            json!({"type": "send", "id": "bad", "text": "x"}),
            json!({"type": "answer", "id": ID, "requestId": "r", "decision": "maybe"}),
            json!(7),
        ] {
            assert!(handle(&f, &m).await.is_empty(), "{m}");
        }
        assert!(f.sent.lock().unwrap().is_empty() && f.answered.lock().unwrap().is_empty());
    }

    #[test]
    fn phone_events_drop_attachment_paths_and_trim_tool_output() {
        let user = AgentEvent::UserMessage {
            text: "see".into(),
            attachments: vec![AttachmentRef {
                name: "a.png".into(),
                mime: "image/png".into(),
                path: Some("/home/x/a.png".into()),
            }],
        };
        assert_eq!(for_phone(&user)["attachments"], json!([]));
        let tool = AgentEvent::ToolResult {
            id: "t".into(),
            output: json!({"stdout": "x".repeat(5000)}),
            is_error: false,
        };
        let out = for_phone(&tool);
        let s = out["output"]["stdout"].as_str().unwrap();
        assert_eq!(s.chars().count(), OUTPUT_MAX + 1);
        assert!(s.ends_with('…'));
    }

    #[tokio::test]
    async fn history_keeps_the_last_200() {
        let f = Fake {
            history: (0..250)
                .map(|i| AgentEvent::TextDelta {
                    text: i.to_string(),
                })
                .collect(),
            ..Default::default()
        };
        let out = handle(&f, &json!({"type": "history", "id": ID})).await;
        let events = out[0]["events"].as_array().unwrap();
        assert_eq!(events.len(), HISTORY_MAX);
        assert_eq!(events[0]["text"], "50");
    }
}
