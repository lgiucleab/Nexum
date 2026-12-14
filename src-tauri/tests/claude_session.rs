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

/// True while a process with this pid exists (best effort, per OS).
fn process_alive(pid: u32) -> bool {
    if cfg!(windows) {
        let out = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).contains(&pid.to_string())
    } else {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .status()
            .unwrap()
            .success()
    }
}

/// Spawns the fake in `spawn-child` mode through `adapter`, returns the
/// session and the grandchild's pid read from stderr.
async fn spawn_with_grandchild(
    adapter: ClaudeAdapter,
    dir: &std::path::Path,
) -> (nexum_lib::adapters::Spawned, u32) {
    let mut spawned = adapter
        .spawn(&account(), dir, SpawnOptions::default())
        .await
        .unwrap();
    let pid = loop {
        let e = tokio::time::timeout(Duration::from_secs(10), spawned.events.recv())
            .await
            .expect("child pid in time")
            .expect("stream open");
        if let AgentEvent::Error { message } = e
            && let Some(pid) = message.strip_prefix("child-pid ")
        {
            break pid.trim().parse::<u32>().unwrap();
        }
    };
    (spawned, pid)
}

#[tokio::test]
async fn shutdown_kills_whole_process_tree() {
    let dir = tempfile::tempdir().unwrap();
    let (mut spawned, pid) = spawn_with_grandchild(adapter("spawn-child"), dir.path()).await;
    assert!(process_alive(pid));
    spawned.session.shutdown().await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!process_alive(pid), "grandchild {pid} survived shutdown");
}

/// On Windows, npm installs CLIs as `.cmd` shims run through cmd.exe; killing
/// cmd.exe alone would leave the real CLI running.
#[cfg(windows)]
#[tokio::test]
async fn shutdown_through_cmd_shim_kills_real_cli() {
    let dir = tempfile::tempdir().unwrap();
    let shim_dir = dir.path().join("José Pérez");
    std::fs::create_dir_all(&shim_dir).unwrap();
    let shim = shim_dir.join("claude.cmd");
    std::fs::write(&shim, format!("@\"{}\" %*\r\n", fake_cli().display())).unwrap();
    let mut adapter = adapter("spawn-child");
    adapter.cli_override = Some(shim);
    let (mut spawned, pid) = spawn_with_grandchild(adapter, dir.path()).await;
    spawned.session.shutdown().await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(
        !process_alive(pid),
        "process {pid} survived shutdown through the shim"
    );
}

#[tokio::test]
async fn cli_exit_is_reported() {
    let dir = tempfile::tempdir().unwrap();
    let mut spawned = adapter("crash")
        .spawn(&account(), dir.path(), SpawnOptions::default())
        .await
        .unwrap();
    spawned.session.send_message("hi", &[]).await.unwrap();
    loop {
        let e = tokio::time::timeout(Duration::from_secs(5), spawned.events.recv())
            .await
            .expect("exit reported in time")
            .expect("stream open until the exit event");
        if let AgentEvent::Exited { code } = e {
            assert_eq!(code, Some(3));
            break;
        }
    }
}

#[tokio::test]
async fn session_survives_invalid_utf8_lines() {
    let dir = tempfile::tempdir().unwrap();
    let mut spawned = adapter("garbage")
        .spawn(&account(), dir.path(), SpawnOptions::default())
        .await
        .unwrap();
    spawned.session.send_message("hi", &[]).await.unwrap();
    let (mut saw_unknown, mut saw_warning, mut turn_ended) = (false, false, false);
    // stderr is read on its own task, so its event may come after TurnEnd:
    // keep reading until all three were seen (or time runs out).
    while !(saw_unknown && saw_warning && turn_ended) {
        let e = tokio::time::timeout(Duration::from_secs(5), spawned.events.recv())
            .await
            .expect("all events in time despite garbage")
            .expect("stream open");
        match e {
            AgentEvent::Unknown { raw } if raw.contains("not utf-8") => saw_unknown = true,
            AgentEvent::Error { message } if message.contains("warning") => saw_warning = true,
            AgentEvent::TurnEnd { .. } => turn_ended = true,
            _ => {}
        }
    }
    assert!(saw_unknown && saw_warning);
    spawned.session.shutdown().await.unwrap();
}

/// A run that times out (one-shot CLI, git) must not leave anything it
/// started running: the helper kills the whole tree.
#[tokio::test]
async fn timed_out_run_kills_whole_process_tree() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("pid");
    let mut cmd = tokio::process::Command::new(fake_cli());
    cmd.env("FAKE_CLI_MODE", "spawn-child")
        .env("FAKE_CLI_CHILD_PID_LOG", &log)
        .current_dir(dir.path());
    let err = nexum_lib::process::output_within(cmd, Some("input".into()), Duration::from_secs(2))
        .await
        .unwrap_err();
    assert!(
        matches!(err, nexum_lib::process::RunError::Timeout),
        "{err:?}"
    );
    let pid: u32 = std::fs::read_to_string(&log)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!process_alive(pid), "grandchild {pid} survived the timeout");
}

/// A run whose future is dropped (a one-shot the user stopped) must not leave
/// anything it started running either.
#[tokio::test]
async fn dropped_run_kills_whole_process_tree() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("pid");
    let mut cmd = tokio::process::Command::new(fake_cli());
    cmd.env("FAKE_CLI_MODE", "spawn-child")
        .env("FAKE_CLI_CHILD_PID_LOG", &log)
        .current_dir(dir.path());
    let run = tokio::spawn(nexum_lib::process::output_within(
        cmd,
        Some("input".into()),
        Duration::from_secs(60),
    ));
    let start = Instant::now();
    let pid: u32 = loop {
        if let Some(pid) = std::fs::read_to_string(&log)
            .ok()
            .and_then(|s| s.trim().parse().ok())
        {
            break pid;
        }
        assert!(start.elapsed() < Duration::from_secs(10), "no child pid");
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    run.abort();
    let _ = run.await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!process_alive(pid), "grandchild {pid} survived the cancel");
}
