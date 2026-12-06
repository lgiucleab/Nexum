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
