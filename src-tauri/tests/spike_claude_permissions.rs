//! Live spike 3 (ignored by default: uses the real `claude` CLI and the
//! default account). Run with:
//! `cargo test --test spike_claude_permissions -- --ignored --nocapture`
//!
//! Checks that a write in the default permission mode reaches Nexum as a
//! `PermissionRequest`, and that Allow creates the file while Deny does not.

use nexum_lib::adapters::claude::ClaudeAdapter;
use nexum_lib::adapters::{AccountRef, AgentAdapter, ClientKind, SpawnOptions};
use nexum_lib::events::{AgentEvent, PermissionDecision};
use std::time::Duration;
use uuid::Uuid;

/// Asks Claude to write `perm.txt`, answers the permission request with
/// `decision`, and returns whether the file exists afterwards.
async fn write_with(decision: PermissionDecision) -> bool {
    let dir = tempfile::tempdir().unwrap();
    let account = AccountRef {
        id: Uuid::now_v7(),
        client: ClientKind::Claude,
        config_dir: None,
    };
    let mut s = ClaudeAdapter::default()
        .spawn(&account, dir.path(), SpawnOptions::default())
        .await
        .unwrap();
    s.session
        .send_message(
            "Create a file named perm.txt containing exactly: ok. Use only the Write tool.",
            &[],
        )
        .await
        .unwrap();
    let mut asked = 0;
    loop {
        let e = tokio::time::timeout(Duration::from_secs(120), s.events.recv())
            .await
            .unwrap()
            .unwrap();
        match e {
            AgentEvent::PermissionRequest { id, tool, .. } => {
                println!("{decision:?}: permission request for {tool}");
                asked += 1;
                s.session.answer_permission(&id, decision).await.unwrap();
            }
            AgentEvent::TurnEnd { .. } => break,
            _ => {}
        }
    }
    assert!(asked >= 1, "no permission request arrived");
    let exists = dir.path().join("perm.txt").exists();
    s.session.shutdown().await.unwrap();
    exists
}

#[tokio::test]
#[ignore]
async fn spike_claude_permission_cards() {
    assert!(
        write_with(PermissionDecision::Allow).await,
        "allowed write did not happen"
    );
    assert!(
        !write_with(PermissionDecision::Deny).await,
        "denied write happened"
    );
}
