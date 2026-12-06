//! Checks the recordings from spike 4 for the clients that have no adapter
//! yet (OpenCode, Codex): every line is JSON with a `type`, and the facts
//! SPIKES.md relies on are really in the recordings.

use serde_json::Value;

const OPENCODE_TURN1: &str = include_str!("fixtures/opencode/turn1.jsonl");
const OPENCODE_TURN2: &str = include_str!("fixtures/opencode/turn2.jsonl");
const CODEX_SIGNED_OUT: &str = include_str!("fixtures/codex/exec_signed_out.jsonl");

/// Parses every non-empty line, failing on non-JSON or a missing `type`.
fn events(fixture: &str) -> Vec<Value> {
    fixture
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            let v: Value = serde_json::from_str(l).expect("JSON line");
            assert!(v["type"].is_string(), "no type in {l}");
            v
        })
        .collect()
}

#[test]
fn opencode_fixtures_are_line_json_with_text_and_finish() {
    for f in [OPENCODE_TURN1, OPENCODE_TURN2] {
        let ev = events(f);
        assert!(ev.iter().any(|e| e["type"] == "text"));
        assert_eq!(ev.last().unwrap()["type"], "step_finish");
    }
}

#[test]
fn opencode_session_continues_with_same_id() {
    let id = |f: &str| events(f)[0]["sessionID"].as_str().unwrap().to_string();
    assert_eq!(id(OPENCODE_TURN1), id(OPENCODE_TURN2));
}

#[test]
fn codex_signed_out_reports_errors_as_json() {
    let ev = events(CODEX_SIGNED_OUT);
    assert_eq!(ev[0]["type"], "thread.started");
    assert!(ev.iter().any(|e| e["type"] == "error"));
}
