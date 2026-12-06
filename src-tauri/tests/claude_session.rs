//! Integration tests for the Claude adapter's process handling, run against
//! the `fake_cli` example instead of the real CLI so they work in CI.

use nexum_lib::adapters::claude::ClaudeAdapter;
use nexum_lib::adapters::{AccountRef, AgentAdapter, ClientKind, SpawnOptions};
use nexum_lib::events::{AgentEvent, PermissionDecision};
use std::path::PathBuf;
use std::time::{Duration, Instant};
use uuid::Uuid;

/// Path of the compiled `fake_cli` example. `CARGO_TARGET_TMPDIR` is
/// `<target>/tmp`, which works with any target dir and cargo's build-dir layout.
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

/// A default-login Claude account (no config dir).
fn account() -> AccountRef {
    AccountRef {
        id: Uuid::now_v7(),
        client: ClientKind::Claude,
        config_dir: None,
    }
}

/// Adapter wired to the fake CLI, with the given mode and fixture file name.
fn adapter_with(mode: &str, fixture: &str) -> ClaudeAdapter {
    let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/claude")
        .join(fixture);
    ClaudeAdapter {
        cli_override: Some(fake_cli()),
        extra_env: vec![
            ("FAKE_CLI_MODE".into(), mode.into()),
            ("FAKE_CLI_FIXTURE".into(), fixture.into_os_string()),
        ],
    }
}

/// Adapter replaying the multi-turn fixture.
fn adapter(mode: &str) -> ClaudeAdapter {
    adapter_with(mode, "multi_turn.jsonl")
}

#[tokio::test]
async fn session_streams_events_from_cli() {
    let dir = tempfile::tempdir().unwrap();
    let mut spawned = adapter("replay")
        .spawn(&account(), dir.path(), SpawnOptions::default())
        .await
        .unwrap();
    for _turn in 0..2 {
        spawned.session.send_message("hi", &[]).await.unwrap();
        loop {
            let e = tokio::time::timeout(Duration::from_secs(5), spawned.events.recv())
                .await
                .expect("event in time")
                .expect("stream open");
            if matches!(e, AgentEvent::TurnEnd { .. }) {
                break;
            }
        }
    }
    assert!(
        spawned.session.usage().is_some(),
        "usage from rate_limit_event"
    );
    spawned.session.shutdown().await.unwrap();
}

#[tokio::test]
async fn shutdown_kills_child_within_timeout() {
    let dir = tempfile::tempdir().unwrap();
    let mut spawned = adapter("hang")
        .spawn(&account(), dir.path(), SpawnOptions::default())
        .await
        .unwrap();
    let start = Instant::now();
    spawned.session.shutdown().await.unwrap();
    assert!(
        start.elapsed() < Duration::from_secs(3),
        "took {:?}",
        start.elapsed()
    );
    // The event stream closes once the child is gone.
    let rest = tokio::time::timeout(Duration::from_secs(2), async {
        while spawned.events.recv().await.is_some() {}
    })
    .await;
    assert!(rest.is_ok(), "event stream did not close");
}

#[tokio::test]
async fn spawn_reports_missing_cli() {
    let dir = tempfile::tempdir().unwrap();
    let adapter = ClaudeAdapter {
        cli_override: Some(dir.path().join("no-such-cli")),
        extra_env: vec![],
    };
    let err = adapter
        .spawn(&account(), dir.path(), SpawnOptions::default())
        .await
        .err()
        .expect("error");
    assert!(err.to_string().contains("not found"), "{err}");
}

#[tokio::test]
async fn answer_permission_writes_control_response() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("stdin.log");
    let mut adapter = adapter_with("replay", "perm_allow.jsonl");
    adapter
        .extra_env
        .push(("FAKE_CLI_STDIN_LOG".into(), log.clone().into_os_string()));
    let mut spawned = adapter
        .spawn(&account(), dir.path(), SpawnOptions::default())
        .await
        .unwrap();
    spawned.session.send_message("write it", &[]).await.unwrap();
    let (id, input) = loop {
        let e = tokio::time::timeout(Duration::from_secs(5), spawned.events.recv())
            .await
            .unwrap()
            .unwrap();
        if let AgentEvent::PermissionRequest { id, input, .. } = e {
            break (id, input);
        }
    };
    spawned
        .session
        .answer_permission(&id, PermissionDecision::Allow)
        .await
        .unwrap();
    // Unknown ids are rejected instead of sending a reply the CLI never asked for.
    assert!(
        spawned
            .session
            .answer_permission("no-such-id", PermissionDecision::Allow)
            .await
            .is_err()
    );
    spawned.session.shutdown().await.unwrap();
    let sent = std::fs::read_to_string(&log).unwrap();
    let reply: serde_json::Value =
        serde_json::from_str(sent.lines().nth(1).expect("reply line")).unwrap();
    assert_eq!(reply["response"]["request_id"], id.as_str());
    assert_eq!(reply["response"]["response"]["behavior"], "allow");
    assert_eq!(reply["response"]["response"]["updatedInput"], input);
}
