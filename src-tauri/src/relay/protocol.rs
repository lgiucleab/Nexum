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
/// Longest string in a tool call or result sent to the phone, in characters.
pub const OUTPUT_MAX: usize = 2000;
/// Longest conversation text sent to the phone, in characters.
pub const TEXT_MAX: usize = 8000;
/// Most JSON bytes in one history reply: sealed and base64'd it stays under
/// the relay's 256 KiB frame limit (base64 adds a third, the seal 28 bytes).
pub const HISTORY_BYTES: usize = 150 * 1024;
/// Sessions whose live events go to the phones: the ones opened last.
const WATCH_MAX: usize = 5;

/// The sessions the phones have open, newest last. Live events of other
/// sessions are not sent: the phone would drop them, and every frame counts
/// against the Worker's free quota.
#[derive(Default)]
pub struct Watch(Vec<Uuid>);

impl Watch {
    /// A phone opened session `id`.
    pub fn open(&mut self, id: Uuid) {
        self.0.retain(|x| *x != id);
        self.0.push(id);
        if self.0.len() > WATCH_MAX {
            self.0.remove(0);
        }
    }

    /// Whether `id`'s live events go to the phones.
    pub fn wants(&self, id: Uuid) -> bool {
        self.0.contains(&id)
    }
}

/// The desktop as the phone sees it.
#[async_trait]
pub trait Desk: Send + Sync {
    /// Every session the phone may control, as `sessions` list entries.
    fn sessions(&self) -> Vec<Value>;
    /// Whether session `id` is one of those (not handed off, not synced from elsewhere).
    fn controllable(&self, id: Uuid) -> bool;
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
    // Sessions the list hides stay out of reach, whatever id the phone sends.
    if let Some(id) = id()
        && !desk.controllable(id)
    {
        return error("session.not_found".into());
    }
    match msg.get("type").and_then(Value::as_str) {
        Some("sessions") => vec![json!({"type": "sessions", "sessions": desk.sessions()})],
        Some("history") => {
            let Some(id) = id() else { return vec![] };
            let all = desk.history(id);
            let tail = &all[all.len().saturating_sub(HISTORY_MAX)..];
            // Newest first until the byte budget is spent, then back in order.
            let mut events = Vec::new();
            let mut bytes = 0;
            for e in tail.iter().rev() {
                let v = for_phone(e);
                bytes += serde_json::to_vec(&v).map_or(0, |b| b.len() + 1);
                if bytes > HISTORY_BYTES - 256 {
                    break;
                }
                events.push(v);
            }
            events.reverse();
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
        AgentEvent::UserMessage { .. } => {
            v["attachments"] = json!([]);
            trim_strings(&mut v["text"], TEXT_MAX);
        }
        AgentEvent::TextDelta { .. } => trim_strings(&mut v["text"], TEXT_MAX),
        // Tool calls and results (and anything else) can carry whole files.
        _ => trim_strings(&mut v, OUTPUT_MAX),
    }
    v
}

/// Cuts every string inside `v` to `max` characters, adding `…`.
fn trim_strings(v: &mut Value, max: usize) {
    match v {
        Value::String(s) if s.chars().count() > max => {
            *s = s.chars().take(max).collect::<String>() + "…";
        }
        Value::Array(a) => a.iter_mut().for_each(|x| trim_strings(x, max)),
        Value::Object(o) => o.values_mut().for_each(|x| trim_strings(x, max)),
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
        fn controllable(&self, id: Uuid) -> bool {
            id.to_string() != HIDDEN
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
    /// A session the list hides (handed off, or synced from another device).
    const HIDDEN: &str = "00000000-0000-0000-0000-0000000000bb";

    #[tokio::test]
    async fn hidden_sessions_cannot_be_read_or_driven() {
        let f = Fake {
            history: vec![AgentEvent::TextDelta {
                text: "secret".into(),
            }],
            ..Default::default()
        };
        let no = vec![json!({"type": "error", "code": "session.not_found"})];
        for m in [
            json!({"type": "history", "id": HIDDEN}),
            json!({"type": "send", "id": HIDDEN, "text": "x"}),
            json!({"type": "answer", "id": HIDDEN, "requestId": "r", "decision": "allow"}),
        ] {
            assert_eq!(handle(&f, &m).await, no, "{m}");
        }
        assert!(f.sent.lock().unwrap().is_empty() && f.answered.lock().unwrap().is_empty());
    }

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
                from: None,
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

    #[test]
    fn phone_events_trim_tool_inputs_and_long_text() {
        let write = AgentEvent::ToolCall {
            id: "w".into(),
            name: "Write".into(),
            input: json!({"content": "x".repeat(50_000)}),
        };
        let s = for_phone(&write)["input"]["content"]
            .as_str()
            .unwrap()
            .chars()
            .count();
        assert_eq!(s, OUTPUT_MAX + 1);
        let long = AgentEvent::TextDelta {
            text: "y".repeat(50_000),
        };
        assert_eq!(
            for_phone(&long)["text"].as_str().unwrap().chars().count(),
            TEXT_MAX + 1
        );
    }

    #[tokio::test]
    async fn history_fits_in_one_relay_frame() {
        let big = |i: usize| AgentEvent::ToolCall {
            id: i.to_string(),
            name: "Write".into(),
            input: json!({"a": "x".repeat(1999), "b": "y".repeat(1999), "c": "z".repeat(1999)}),
        };
        let f = Fake {
            history: (0..200).map(big).collect(),
            ..Default::default()
        };
        let out = handle(&f, &json!({"type": "history", "id": ID})).await;
        let bytes = serde_json::to_vec(&out[0]).unwrap().len();
        assert!(bytes <= HISTORY_BYTES, "{bytes}");
        // The newest events are the ones kept.
        let events = out[0]["events"].as_array().unwrap();
        assert_eq!(events.last().unwrap()["id"], "199");
    }

    #[test]
    fn watch_follows_the_last_opened_sessions() {
        let mut w = Watch::default();
        let ids: Vec<Uuid> = (0..7).map(|_| Uuid::now_v7()).collect();
        assert!(!w.wants(ids[0]));
        for id in &ids {
            w.open(*id);
        }
        assert!(!w.wants(ids[0]) && !w.wants(ids[1]));
        assert!(ids[2..].iter().all(|id| w.wants(*id)));
        w.open(ids[2]);
        w.open(Uuid::now_v7());
        // Opening again keeps it: the oldest other one goes.
        assert!(w.wants(ids[2]) && !w.wants(ids[3]));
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
