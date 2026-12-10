//! Integration tests for the OpenCode chat adapter, run against the
//! `fake_cli` example replaying redacted ACP recordings from OpenCode 1.19.6
//! (free model, no account), so they work in CI without the real CLI.

use nexum_lib::adapters::opencode::OpenCodeAdapter;
use nexum_lib::adapters::{AccountRef, AgentAdapter, ClientKind, SpawnOptions, Spawned};
use nexum_lib::events::{AgentEvent, PermissionDecision};
use std::path::{Path, PathBuf};
use std::time::Duration;
use uuid::Uuid;

/// Path of the compiled `fake_cli` example (see `claude_session.rs`).
fn fake_cli() -> PathBuf {
    let target = PathBuf::from(env!("CARGO_TARGET_TMPDIR"));
    let profile = if cfg!(debug_assertions) {
        "debug"
    } else {
        "release"
    };
    target
        .parent()
        .unwrap()
        .join(profile)
        .join("examples")
        .join(format!("fake_cli{}", std::env::consts::EXE_SUFFIX))
}

/// An OpenCode account with the CLI's default folders.
fn account() -> AccountRef {
    AccountRef {
        id: Uuid::now_v7(),
        client: ClientKind::OpenCode,
        config_dir: None,
    }
}

/// Adapter replaying `fixture` in `mode`, logging stdin to `log`.
fn adapter(mode: &str, fixture: &str, log: &Path) -> OpenCodeAdapter {
    let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/opencode")
        .join(fixture);
    OpenCodeAdapter {
        cli_override: Some(fake_cli()),
        extra_env: vec![
            ("FAKE_CLI_MODE".into(), mode.into()),
            ("FAKE_CLI_FIXTURE".into(), fixture.into_os_string()),
            ("FAKE_CLI_STDIN_LOG".into(), log.as_os_str().to_owned()),
        ],
    }
}

/// Starts a session on `fixture`; returns it, the stdin log path and the temp dir.
async fn start(fixture: &str, resume: Option<&str>) -> (Spawned, PathBuf, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("stdin.log");
    let options = SpawnOptions {
        resume: resume.map(String::from),
        ..Default::default()
    };
    let spawned = adapter("acp", fixture, &log)
        .spawn(&account(), dir.path(), options)
        .await
        .expect("spawn");
    (spawned, log, dir)
}

/// Collects events until `stop` matches one (included), failing after 10 s.
async fn until(spawned: &mut Spawned, stop: impl Fn(&AgentEvent) -> bool) -> Vec<AgentEvent> {
    let mut seen = Vec::new();
    loop {
        let e = tokio::time::timeout(Duration::from_secs(10), spawned.events.recv())
            .await
            .unwrap_or_else(|_| panic!("timed out; saw {seen:?}"))
            .unwrap_or_else(|| panic!("stream ended; saw {seen:?}"));
        let done = stop(&e);
        seen.push(e);
        if done {
            return seen;
        }
    }
}

/// Waits (up to 5 s) until the fake CLI has logged a stdin line containing
/// `needle`: the fixture may finish the turn before it reads our answer.
async fn logged(log: &Path, needle: &str) -> bool {
    for _ in 0..100 {
        if std::fs::read_to_string(log)
            .unwrap_or_default()
            .contains(needle)
        {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

/// True for the end of a turn.
fn turn_end(e: &AgentEvent) -> bool {
    matches!(e, AgentEvent::TurnEnd { .. })
}

/// The streamed text in `events`.
fn text(events: &[AgentEvent]) -> String {
    events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::TextDelta { text } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn session_started_lists_models_and_modes() {
    let (mut s, _log, _dir) = start("acp_turn.jsonl", None).await;
    let first = until(&mut s, |e| matches!(e, AgentEvent::SessionStarted { .. })).await;
    let Some(AgentEvent::SessionStarted {
        cli_session_id,
        model,
        models,
        modes,
        ..
    }) = first.last()
    else {
        unreachable!()
    };
    assert_eq!(cli_session_id, "ses_fixture");
    assert_eq!(model.as_deref(), Some("opencode/big-pickle"));
    assert!(
        models.contains(&"opencode/big-pickle".to_string()),
        "{models:?}"
    );
    assert_eq!(modes, &["build", "plan"]);
}

#[tokio::test]
async fn plain_turn_streams_text_and_ends_with_cost() {
    let (mut s, log, _dir) = start("acp_turn.jsonl", None).await;
    s.session
        .send_message("Reply with exactly: one", &[])
        .await
        .unwrap();
    let events = until(&mut s, turn_end).await;
    assert!(text(&events).contains("one"), "{events:?}");
    let Some(AgentEvent::TurnEnd {
        cost_usd,
        is_error,
        context_window,
        ..
    }) = events.last()
    else {
        unreachable!()
    };
    assert!(!is_error);
    assert_eq!(*cost_usd, Some(0.0));
    assert!(context_window.is_some());
    let sent = std::fs::read_to_string(log).unwrap();
    assert!(
        sent.contains("\"writeTextFile\":false"),
        "no fs capability: {sent}"
    );
    assert!(sent.contains("Reply with exactly: one"));
}

#[tokio::test]
async fn allowed_edit_answers_once() {
    let (mut s, log, _dir) = start("acp_edit_allowed.jsonl", None).await;
    s.session
        .send_message("create hello.txt", &[])
        .await
        .unwrap();
    let asked = until(&mut s, |e| {
        matches!(e, AgentEvent::PermissionRequest { .. })
    })
    .await;
    let Some(AgentEvent::PermissionRequest { id, .. }) = asked.last() else {
        unreachable!()
    };
    s.session
        .answer_permission(id, PermissionDecision::Allow)
        .await
        .unwrap();
    let events = until(&mut s, turn_end).await;
    assert!(
        events.iter().any(|e| matches!(
            e,
            AgentEvent::ToolResult {
                is_error: false,
                ..
            }
        )),
        "{events:?}"
    );
    assert!(logged(&log, "\"optionId\":\"once\"").await);
}

#[tokio::test]
async fn rejected_command_ends_failed() {
    let (mut s, log, _dir) = start("acp_command_rejected.jsonl", None).await;
    s.session.send_message("run ls -la", &[]).await.unwrap();
    let mut events = until(&mut s, |e| {
        matches!(e, AgentEvent::PermissionRequest { .. })
    })
    .await;
    let Some(AgentEvent::PermissionRequest { id, .. }) = events.last().cloned() else {
        unreachable!()
    };
    s.session
        .answer_permission(&id, PermissionDecision::Deny)
        .await
        .unwrap();
    events.extend(until(&mut s, turn_end).await);
    assert!(
        events
            .iter()
            .any(|e| matches!(e, AgentEvent::ToolResult { is_error: true, .. })),
        "{events:?}"
    );
    assert!(logged(&log, "\"optionId\":\"reject\"").await);
}

#[tokio::test]
async fn cancel_returns_cancelled_turn_end() {
    let (mut s, log, _dir) = start("acp_cancelled.jsonl", None).await;
    s.session.send_message("count to 200", &[]).await.unwrap();
    s.session.interrupt().await.unwrap();
    let events = until(&mut s, turn_end).await;
    assert!(matches!(
        events.last(),
        Some(AgentEvent::TurnEnd {
            is_error: false,
            ..
        })
    ));
    assert!(logged(&log, "session/cancel").await);
}

#[tokio::test]
async fn load_does_not_replay_history_as_new_events() {
    let (mut s, log, _dir) = start("acp_load.jsonl", Some("ses_fixture")).await;
    let sent = std::fs::read_to_string(&log).unwrap();
    assert!(
        sent.contains("session/load") && !sent.contains("session/new"),
        "{sent}"
    );
    let before = until(&mut s, |e| matches!(e, AgentEvent::SessionStarted { .. })).await;
    assert!(text(&before).is_empty(), "history replayed: {before:?}");
    s.session
        .send_message("What word did you reply?", &[])
        .await
        .unwrap();
    let events = until(&mut s, turn_end).await;
    assert!(text(&events).contains("one"), "{events:?}");
}

#[tokio::test]
async fn model_error_ends_the_turn_with_its_message() {
    let (mut s, _log, _dir) = start("acp_model_error.jsonl", None).await;
    s.session.send_message("hi", &[]).await.unwrap();
    let events = until(&mut s, turn_end).await;
    assert!(
        events.iter().any(
            |e| matches!(e, AgentEvent::Error { message } if message.contains("Model is unavailable"))
        ),
        "{events:?}"
    );
    assert!(matches!(
        events.last(),
        Some(AgentEvent::TurnEnd { is_error: true, .. })
    ));
}

#[tokio::test]
async fn exit_mid_turn_reports_exited() {
    let (mut s, _log, _dir) = start("acp_turn.jsonl", None).await;
    s.session.send_message("first", &[]).await.unwrap();
    until(&mut s, turn_end).await;
    // The recording has no second turn: the fake CLI exits with code 3.
    s.session.send_message("second", &[]).await.unwrap();
    let events = until(&mut s, |e| matches!(e, AgentEvent::Exited { .. })).await;
    assert!(
        matches!(events.last(), Some(AgentEvent::Exited { code: Some(3) })),
        "{events:?}"
    );
    // Exited alone ends the turn: a TurnEnd first would mark the crash as a stop.
    assert!(!events.iter().any(turn_end), "{events:?}");
}

#[tokio::test]
async fn one_shot_joins_text_parts() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("stdin.log");
    let out = adapter("print", "turn1.jsonl", &log)
        .one_shot(&account(), dir.path(), "Reply with exactly: one", "")
        .await
        .unwrap();
    assert!(!out.is_empty() && !out.contains('{'), "{out}");
}

#[tokio::test]
async fn missing_cli_is_reported() {
    let dir = tempfile::tempdir().unwrap();
    let adapter = OpenCodeAdapter {
        cli_override: Some(dir.path().join("no-such-opencode")),
        extra_env: vec![],
    };
    let err = adapter
        .spawn(&account(), dir.path(), SpawnOptions::default())
        .await
        .err()
        .expect("must fail");
    assert!(
        err.to_string().contains("not found") || err.to_string().contains("start"),
        "{err}"
    );
}

#[tokio::test]
async fn values_opencode_does_not_offer_are_not_sent() {
    // A draft switched from a Claude account keeps Claude's model and mode.
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("stdin.log");
    let options = SpawnOptions {
        model: Some("opus".into()),
        permission_mode: Some("acceptEdits".into()),
        ..Default::default()
    };
    let mut s = adapter("acp", "acp_turn.jsonl", &log)
        .spawn(&account(), dir.path(), options)
        .await
        .expect("spawn");
    s.session
        .send_message("Reply with exactly: one", &[])
        .await
        .unwrap();
    let events = until(&mut s, turn_end).await;
    assert!(text(&events).contains("one"), "{events:?}");
    assert!(
        !std::fs::read_to_string(&log)
            .unwrap()
            .contains("set_config_option")
    );
}

#[tokio::test]
async fn each_turn_records_only_its_own_cost() {
    // `acp_turn.jsonl` twice, with the running cost edited to $0.10 then $0.25:
    // ACP's usage_update carries the conversation's running total.
    let (mut s, _log, _dir) = start("acp_cost_two_turns.jsonl", None).await;
    let cost = |events: Vec<AgentEvent>| match events.last() {
        Some(AgentEvent::TurnEnd { cost_usd, .. }) => cost_usd.unwrap(),
        other => panic!("{other:?}"),
    };
    s.session.send_message("one", &[]).await.unwrap();
    assert!((cost(until(&mut s, turn_end).await) - 0.10).abs() < 1e-9);
    s.session.send_message("two", &[]).await.unwrap();
    assert!((cost(until(&mut s, turn_end).await) - 0.15).abs() < 1e-9);
}

#[tokio::test]
async fn stop_answers_open_permission_cards_as_cancelled() {
    let (mut s, log, _dir) = start("acp_edit_allowed.jsonl", None).await;
    s.session
        .send_message("create hello.txt", &[])
        .await
        .unwrap();
    until(&mut s, |e| {
        matches!(e, AgentEvent::PermissionRequest { .. })
    })
    .await;
    // ACP expects every open request answered "cancelled" alongside session/cancel.
    s.session.interrupt().await.unwrap();
    assert!(logged(&log, "\"outcome\":\"cancelled\"").await);
    assert!(logged(&log, "session/cancel").await);
}

#[tokio::test]
async fn attachments_become_prompt_blocks() {
    let (mut s, log, dir) = start("acp_turn.jsonl", None).await;
    let (png, md, pdf) = (
        dir.path().join("a.png"),
        dir.path().join("n.md"),
        dir.path().join("d.pdf"),
    );
    std::fs::write(&png, [1u8, 2, 3]).unwrap();
    std::fs::write(&md, "# MANGO").unwrap();
    std::fs::write(&pdf, b"%PDF").unwrap();
    s.session
        .send_message("look", &[png, md, pdf])
        .await
        .unwrap();
    until(&mut s, turn_end).await;
    let sent = std::fs::read_to_string(&log).unwrap();
    let prompt = sent.lines().find(|l| l.contains("session/prompt")).unwrap();
    let v: serde_json::Value = serde_json::from_str(prompt).unwrap();
    assert_eq!(
        v["params"]["prompt"],
        serde_json::json!([
            {"type": "image", "mimeType": "image/png", "data": "AQID"},
            {"type": "resource", "resource": {"uri": "file:///n.md", "mimeType": "text/markdown", "text": "# MANGO"}},
            {"type": "resource", "resource": {"uri": "file:///d.pdf", "mimeType": "application/pdf", "blob": "JVBERg=="}},
            {"type": "text", "text": "look"}
        ])
    );
}

#[tokio::test]
async fn attachments_alone_send_no_empty_text() {
    let (mut s, log, dir) = start("acp_turn.jsonl", None).await;
    let md = dir.path().join("n.md");
    std::fs::write(&md, "# hi").unwrap();
    s.session.send_message("", &[md]).await.unwrap();
    until(&mut s, turn_end).await;
    let sent = std::fs::read_to_string(&log).unwrap();
    let prompt = sent.lines().find(|l| l.contains("session/prompt")).unwrap();
    let v: serde_json::Value = serde_json::from_str(prompt).unwrap();
    assert_eq!(
        v["params"]["prompt"].as_array().unwrap().len(),
        1,
        "{prompt}"
    );
}

#[tokio::test]
async fn attachment_uris_are_encoded() {
    let (mut s, log, dir) = start("acp_turn.jsonl", None).await;
    let md = dir.path().join("my notes #1.md");
    std::fs::write(&md, "# hi").unwrap();
    s.session.send_message("read", &[md]).await.unwrap();
    until(&mut s, turn_end).await;
    let sent = std::fs::read_to_string(&log).unwrap();
    let prompt = sent.lines().find(|l| l.contains("session/prompt")).unwrap();
    let v: serde_json::Value = serde_json::from_str(prompt).unwrap();
    assert_eq!(
        v["params"]["prompt"][0]["resource"]["uri"],
        "file:///my%20notes%20%231.md"
    );
}
