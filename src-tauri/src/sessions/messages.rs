//! Chat history: every normalized event of a session, in order. Append-only
//! (sync groundwork): rows are never updated or renumbered.

use crate::events::AgentEvent;
use crate::storage::{Db, StorageError, now_ms};
use crate::sync::outbox::{self, RecordKind};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// One stored event.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredMessage {
    pub seq: i64,
    /// `user`, `assistant` or `system`.
    pub role: String,
    pub event: AgentEvent,
    pub created_at: i64,
}

/// Appends `event` and returns its `seq` (1, 2, 3… per session).
pub fn append(
    db: &Db,
    session_id: Uuid,
    role: &str,
    event: &AgentEvent,
) -> Result<i64, StorageError> {
    let payload = serde_json::to_value(event).expect("AgentEvent serializes");
    let kind = payload["type"].as_str().unwrap_or("unknown").to_string();
    let id = Uuid::now_v7();
    db.tx(|c| {
        // One statement, so the next seq is computed and taken atomically.
        let seq = c.query_row(
            "INSERT INTO messages (id, session_id, seq, role, kind, payload_json, created_at)
             SELECT ?1, ?2, COALESCE(MAX(seq), 0) + 1, ?3, ?4, ?5, ?6 FROM messages WHERE session_id = ?2
             RETURNING seq",
            params![id.to_string(), session_id.to_string(), role, kind, payload.to_string(), now_ms()],
            |r| r.get(0),
        )?;
        outbox::enqueue(c, id, RecordKind::Message, false)?;
        Ok(seq)
    })
}

/// A session's whole history, in order.
pub fn list(db: &Db, session_id: Uuid) -> Result<Vec<StoredMessage>, StorageError> {
    db.with(|c| {
        let mut st = c.prepare(
            "SELECT seq, role, payload_json, created_at FROM messages WHERE session_id = ?1 ORDER BY seq",
        )?;
        st.query_map([session_id.to_string()], |r| {
            let json: String = r.get(2)?;
            Ok(StoredMessage {
                seq: r.get(0)?,
                role: r.get(1)?,
                event: serde_json::from_str(&json).map_err(|e| {
                    rusqlite::Error::FromSqlConversionFailure(2, rusqlite::types::Type::Text, Box::new(e))
                })?,
                created_at: r.get(3)?,
            })
        })?
        .collect()
    })
}

/// Copies every stored message of `from` into `to` under new ids (a fork's
/// transcript), keeping their order and times. Each copy is synced.
pub fn copy(db: &Db, from: Uuid, to: Uuid) -> Result<(), StorageError> {
    db.tx(|c| {
        let rows: Vec<(i64, String, String, String, i64)> = c
            .prepare(
                "SELECT seq, role, kind, payload_json, created_at FROM messages
                 WHERE session_id = ?1 ORDER BY seq",
            )?
            .query_map([from.to_string()], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        for (seq, role, kind, payload, created_at) in rows {
            let id = Uuid::now_v7();
            c.execute(
                "INSERT INTO messages (id, session_id, seq, role, kind, payload_json, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    id.to_string(),
                    to.to_string(),
                    seq,
                    role,
                    kind,
                    payload,
                    created_at
                ],
            )?;
            outbox::enqueue(c, id, RecordKind::Message, false)?;
        }
        Ok(())
    })
}

/// The newest conversation text of a session (what the user or the CLI
/// wrote) and when it was stored, for the phone's session list.
pub fn last_text(db: &Db, session_id: Uuid) -> Result<Option<(String, i64)>, StorageError> {
    db.with(|c| {
        let mut st = c.prepare(
            "SELECT json_extract(payload_json, '$.text'), created_at FROM messages
             WHERE session_id = ?1 AND kind IN ('user_message', 'text_delta')
             ORDER BY seq DESC LIMIT 1",
        )?;
        let mut rows = st.query_map([session_id.to_string()], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.next().transpose()
    })
}

/// What the CLI wrote in the session's latest turn: every text after the
/// last user message, joined. Empty when it wrote nothing.
pub fn turn_reply(db: &Db, session_id: Uuid) -> Result<String, StorageError> {
    db.with(|c| {
        let mut st = c.prepare(
            "SELECT json_extract(payload_json, '$.text') FROM messages
             WHERE session_id = ?1 AND kind = 'text_delta'
               AND seq > COALESCE((SELECT MAX(seq) FROM messages WHERE session_id = ?1 AND kind = 'user_message'), -1)
             ORDER BY seq",
        )?;
        let parts = st.query_map([session_id.to_string()], |r| r.get::<_, String>(0))?;
        parts.collect::<rusqlite::Result<String>>()
    })
}

/// Most sessions one search returns.
const SEARCH_LIMIT: usize = 50;

/// A session whose conversation mentions the searched text.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub session_id: Uuid,
    pub project_id: Uuid,
    pub account_id: Uuid,
    pub title: String,
    pub client: String,
    /// The text around the most recent match, on one line.
    pub snippet: String,
    /// That message's place in the session (to jump to it).
    pub seq: i64,
}

/// Sessions whose conversation text (what the user and the CLI wrote, not
/// tool output) contains `query`, ignoring ASCII case; newest match first,
/// one hit per session.
pub fn search(db: &Db, query: &str) -> Result<Vec<SearchHit>, StorageError> {
    // `%` and `_` are searched as text, not as LIKE wildcards.
    let escaped = query
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let pattern = format!("%{escaped}%");
    let rows = db.with(|c| {
        // json_extract reads only the text, so key names like "type" never match.
        let mut st = c.prepare(
            "SELECT m.session_id, s.project_id, s.account_id, s.title, s.client, json_extract(m.payload_json, '$.text'), m.seq
             FROM messages m JOIN sessions s ON s.id = m.session_id
             WHERE m.kind IN ('user_message', 'text_delta')
               AND json_extract(m.payload_json, '$.text') LIKE ?1 ESCAPE '\\'
             ORDER BY m.created_at DESC, m.seq DESC",
        )?;
        st.query_map([&pattern], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, i64>(6)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()
    })?;
    let mut hits: Vec<SearchHit> = Vec::new();
    for (session, project, account, title, client, text, seq) in rows {
        let (Ok(session_id), Ok(project_id), Ok(account_id)) = (
            Uuid::parse_str(&session),
            Uuid::parse_str(&project),
            Uuid::parse_str(&account),
        ) else {
            continue;
        };
        if hits.iter().any(|h| h.session_id == session_id) {
            continue;
        }
        hits.push(SearchHit {
            session_id,
            project_id,
            account_id,
            title,
            client,
            snippet: snippet(&text, query),
            seq,
        });
        if hits.len() == SEARCH_LIMIT {
            break;
        }
    }
    Ok(hits)
}

/// About 80 characters of `text` around the first match of `query`, on one
/// line, with `…` where it was cut.
fn snippet(text: &str, query: &str) -> String {
    let chars: Vec<char> = text
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .collect();
    let lower: Vec<char> = chars.iter().map(|c| c.to_ascii_lowercase()).collect();
    let q: Vec<char> = query.chars().map(|c| c.to_ascii_lowercase()).collect();
    let at = (0..=lower.len().saturating_sub(q.len()))
        .find(|&i| lower[i..].starts_with(&q))
        .unwrap_or(0);
    let start = at.saturating_sub(30);
    let end = (at + q.len() + 45).min(chars.len());
    let mut out: String = chars[start..end].iter().collect();
    if start > 0 {
        out = format!("…{}", out.trim_start());
    }
    if end < chars.len() {
        out = format!("{}…", out.trim_end());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::fixture;
    use crate::storage::test_db;
    use std::sync::Arc;

    fn text(t: &str) -> AgentEvent {
        AgentEvent::TextDelta { text: t.into() }
    }

    fn seqs(db: &Db, id: Uuid) -> Vec<i64> {
        list(db, id).unwrap().iter().map(|m| m.seq).collect()
    }

    #[test]
    fn last_text_is_the_newest_conversation_text() {
        let (_d, db) = test_db();
        let s = fixture::session(&db);
        assert_eq!(last_text(&db, s.id).unwrap(), None);
        append(&db, s.id, "assistant", &text("first")).unwrap();
        append(&db, s.id, "assistant", &text("second")).unwrap();
        let tool = AgentEvent::ToolResult {
            id: "t".into(),
            output: "out".into(),
            is_error: false,
        };
        append(&db, s.id, "assistant", &tool).unwrap();
        let (t, at) = last_text(&db, s.id).unwrap().unwrap();
        assert_eq!(t, "second");
        assert!(at > 0);
    }

    #[test]
    fn search_finds_message_text_once_per_session() {
        let (_d, db) = test_db();
        let (a, b, c) = (
            fixture::session(&db),
            fixture::session(&db),
            fixture::session(&db),
        );
        let user = |t: &str| AgentEvent::UserMessage {
            text: t.into(),
            attachments: vec![],
            from: None,
        };
        append(&db, a.id, "user", &user("Why can't the app find node?")).unwrap();
        append(
            &db,
            a.id,
            "assistant",
            &text("Finder gives a bare PATH to every app."),
        )
        .unwrap();
        append(
            &db,
            a.id,
            "assistant",
            &text("The login shell's path is read at start."),
        )
        .unwrap();
        append(&db, b.id, "assistant", &text("Set Path before running.")).unwrap();
        // Tool output and key names are not conversation text.
        let tool = AgentEvent::ToolResult {
            id: "t".into(),
            output: "PATH=/usr/bin".into(),
            is_error: false,
        };
        append(&db, c.id, "assistant", &tool).unwrap();
        let hits = search(&db, "path").unwrap();
        let ids: Vec<Uuid> = hits.iter().map(|h| h.session_id).collect();
        assert_eq!(ids.len(), 2, "{hits:?}");
        assert!(ids.contains(&a.id) && ids.contains(&b.id));
        let first = hits.iter().find(|h| h.session_id == a.id).unwrap();
        // The newest matching message gives the snippet and the place to jump to.
        assert_eq!(first.seq, 3);
        assert!(first.snippet.contains("shell's path"), "{}", first.snippet);
        assert_eq!(first.title, a.title);
        // Matching JSON key names ("text") must not find every message.
        assert!(search(&db, "type").unwrap().is_empty());
    }

    #[test]
    fn search_treats_wildcards_as_text_and_keeps_snippets_short() {
        let (_d, db) = test_db();
        let s = fixture::session(&db);
        let long = format!("{} 100% done {}", "a ".repeat(200), "b ".repeat(200));
        append(&db, s.id, "assistant", &text(&long)).unwrap();
        append(&db, s.id, "assistant", &text("nothing here")).unwrap();
        assert!(search(&db, "_").unwrap().is_empty());
        let hits = search(&db, "100%").unwrap();
        assert_eq!(hits.len(), 1);
        assert!(hits[0].snippet.contains("100% done"));
        assert!(hits[0].snippet.chars().count() <= 90, "{}", hits[0].snippet);
    }

    #[test]
    fn turn_reply_is_only_the_latest_turns_text() {
        let (_d, db) = test_db();
        let s = fixture::session(&db);
        let user = |t: &str| AgentEvent::UserMessage {
            text: t.into(),
            attachments: vec![],
            from: None,
        };
        let said = |t: &str| AgentEvent::TextDelta { text: t.into() };
        assert_eq!(turn_reply(&db, s.id).unwrap(), "");
        for (role, e) in [("user", user("plan it")), ("assistant", said("old"))] {
            append(&db, s.id, role, &e).unwrap();
        }
        for (role, e) in [
            ("user", user("again")),
            ("assistant", said("Step 1. ")),
            ("assistant", said("Step 2.")),
        ] {
            append(&db, s.id, role, &e).unwrap();
        }
        assert_eq!(turn_reply(&db, s.id).unwrap(), "Step 1. Step 2.");
    }

    #[test]
    fn append_assigns_increasing_seq() {
        let (_d, db) = test_db();
        let (a, b) = (fixture::session(&db), fixture::session(&db));
        for _ in 0..3 {
            append(&db, a.id, "assistant", &text("x")).unwrap();
        }
        assert_eq!(append(&db, b.id, "assistant", &text("y")).unwrap(), 1);
        assert_eq!(seqs(&db, a.id), [1, 2, 3]);
    }

    #[test]
    fn append_continues_seq_after_reopen() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("n.db");
        let db = Db::open(&p, &[7; 32]).unwrap();
        let s = fixture::session(&db);
        append(&db, s.id, "assistant", &text("a")).unwrap();
        append(&db, s.id, "assistant", &text("b")).unwrap();
        drop(db);
        let db = Db::open(&p, &[7; 32]).unwrap();
        assert_eq!(append(&db, s.id, "assistant", &text("c")).unwrap(), 3);
    }

    #[test]
    fn concurrent_appends_keep_seq_per_session() {
        let (_d, db) = test_db();
        let db = Arc::new(db);
        let ids = [fixture::session(&db).id, fixture::session(&db).id];
        let threads: Vec<_> = (0..2)
            .map(|_| {
                let db = db.clone();
                std::thread::spawn(move || {
                    for i in 0..50 {
                        for id in ids {
                            append(&db, id, "assistant", &text(&i.to_string())).unwrap();
                        }
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        for id in ids {
            assert_eq!(seqs(&db, id), (1..=100).collect::<Vec<_>>());
        }
    }

    #[test]
    fn messages_round_trip_events() {
        let (_d, db) = test_db();
        let s = fixture::session(&db);
        let events = vec![
            text("hi"),
            AgentEvent::PermissionRequest {
                id: "r1".into(),
                tool: "Bash".into(),
                input: serde_json::json!({"command": "ls"}),
            },
            AgentEvent::TurnEnd {
                cost_usd: Some(0.04),
                is_error: false,
                duration_ms: None,
                context_tokens: None,
                context_window: None,
            },
        ];
        for e in &events {
            append(&db, s.id, "assistant", e).unwrap();
        }
        let got: Vec<_> = list(&db, s.id)
            .unwrap()
            .into_iter()
            .map(|m| m.event)
            .collect();
        assert_eq!(got, events);
    }
}
