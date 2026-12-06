//! Live spike 1 (ignored by default: uses the real `claude` CLI and the
//! developer's default account, which costs usage). Run with:
//! `cargo test --test spike_claude_stream -- --ignored --nocapture`
//!
//! Checks: several turns in one process, `--resume` in a new process, and the
//! stream-json interrupt control request.

use nexum_lib::adapters::claude::ClaudeAdapter;
use nexum_lib::adapters::{AccountRef, AgentAdapter, ClientKind, SpawnOptions, Spawned};
use nexum_lib::events::AgentEvent;
use std::time::Duration;
use uuid::Uuid;

/// The developer's default Claude login.
fn default_account() -> AccountRef {
    AccountRef {
        id: Uuid::now_v7(),
        client: ClientKind::Claude,
        config_dir: None,
    }
}

/// Sends `prompt` and collects events until the turn ends; returns (text, events).
async fn turn(s: &mut Spawned, prompt: &str) -> (String, Vec<AgentEvent>) {
    s.session.send_message(prompt, &[]).await.unwrap();
    let (mut text, mut all) = (String::new(), vec![]);
    loop {
        let e = tokio::time::timeout(Duration::from_secs(120), s.events.recv())
            .await
            .expect("turn finished in time")
            .expect("stream open");
        if let AgentEvent::TextDelta { text: t } = &e {
            text.push_str(t);
        }
        let end = matches!(e, AgentEvent::TurnEnd { .. });
        all.push(e);
        if end {
            return (text, all);
        }
    }
}

#[tokio::test]
#[ignore]
async fn spike_claude_multi_turn_resume_interrupt() {
    let dir = tempfile::tempdir().unwrap();
    let adapter = ClaudeAdapter::default();

    let mut s = adapter
        .spawn(&default_account(), dir.path(), SpawnOptions::default())
        .await
        .unwrap();
    let (one, events) = turn(&mut s, "Reply with only the word one").await;
    let (two, _) = turn(&mut s, "Reply with only the word two").await;
    println!(
        "turn 1: {one:?}  turn 2: {two:?}  usage: {:?}",
        s.session.usage()
    );
    let session_id = events
        .iter()
        .find_map(|e| match e {
            AgentEvent::SessionStarted { cli_session_id, .. } => Some(cli_session_id.clone()),
            _ => None,
        })
        .expect("session id");
    s.session.shutdown().await.unwrap();

    let mut r = adapter
        .spawn(
            &default_account(),
            dir.path(),
            SpawnOptions {
                resume: Some(session_id.clone()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let (first, _) = turn(&mut r, "What word did you reply with first? Only that word").await;
    println!("resumed {session_id}: {first:?}");
    assert!(first.to_lowercase().contains("one"));

    // Interrupt: start a long answer, interrupt after the first text chunk.
    r.session
        .send_message("Count from 1 to 300, one number per line", &[])
        .await
        .unwrap();
    let start = std::time::Instant::now();
    let mut interrupted = false;
    loop {
        let e = tokio::time::timeout(Duration::from_secs(120), r.events.recv())
            .await
            .unwrap()
            .unwrap();
        if matches!(e, AgentEvent::TextDelta { .. }) && !interrupted {
            r.session.interrupt().await.unwrap();
            interrupted = true;
        }
        if let AgentEvent::TurnEnd { is_error, .. } = e {
            println!(
                "turn ended {:?} after start, is_error={is_error}",
                start.elapsed()
            );
            break;
        }
        if let AgentEvent::Error { message } = e {
            println!("stderr: {message}");
        }
    }
    assert!(interrupted);
    // The process must still accept a new turn after an interrupt.
    let (after, _) = turn(&mut r, "Reply with only the word three").await;
    println!("after interrupt: {after:?}");
    r.session.shutdown().await.unwrap();
}
