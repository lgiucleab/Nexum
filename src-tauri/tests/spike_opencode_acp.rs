//! Live spike: drives the real `opencode acp` with the free model
//! `opencode/big-pickle` (no account, no cost), in throwaway isolated XDG
//! folders. Run with `cargo test --test spike_opencode_acp -- --ignored`.
//! It checks that OpenCode accepts the model and mode Nexum sets through
//! `session/set_config_option`, and that a plain turn streams and ends.

use nexum_lib::adapters::opencode::OpenCodeAdapter;
use nexum_lib::adapters::{AccountRef, AgentAdapter, ClientKind, SpawnOptions};
use nexum_lib::events::AgentEvent;
use std::time::Duration;
use uuid::Uuid;

#[tokio::test]
#[ignore = "live: needs the opencode CLI and network"]
async fn spike_opencode_acp_turn_with_model_and_mode() {
    let account_dir = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let account = AccountRef {
        id: Uuid::now_v7(),
        client: ClientKind::OpenCode,
        config_dir: Some(account_dir.path().to_path_buf()),
    };
    let options = SpawnOptions {
        model: Some("opencode/big-pickle".into()),
        permission_mode: Some("plan".into()),
        ..Default::default()
    };
    let mut s = OpenCodeAdapter::default()
        .spawn(&account, project.path(), options)
        .await
        .expect("spawn");
    s.session
        .send_message("Reply with exactly: one", &[])
        .await
        .unwrap();
    let mut seen = Vec::new();
    loop {
        let e = tokio::time::timeout(Duration::from_secs(120), s.events.recv())
            .await
            .expect("timed out")
            .expect("stream ended");
        let end = matches!(e, AgentEvent::TurnEnd { .. });
        seen.push(e);
        if end {
            break;
        }
    }
    let errors: Vec<_> = seen
        .iter()
        .filter(|e| matches!(e, AgentEvent::Error { .. }))
        .collect();
    assert!(errors.is_empty(), "errors: {errors:?}");
    let text: String = seen
        .iter()
        .filter_map(|e| match e {
            AgentEvent::TextDelta { text } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert!(text.to_lowercase().contains("one"), "{seen:?}");
    assert!(matches!(
        seen.last(),
        Some(AgentEvent::TurnEnd {
            is_error: false,
            ..
        })
    ));
    s.session.shutdown().await.unwrap();
}
