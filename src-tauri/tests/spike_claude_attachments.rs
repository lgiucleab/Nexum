//! Live spike (ignored by default: uses the real `claude` CLI and the
//! developer's default account, which costs a little usage). Run with:
//! `cargo test --test spike_claude_attachments -- --ignored --nocapture`
//!
//! Checks that Claude Code reads an image and a PDF sent as content blocks.

use nexum_lib::adapters::claude::ClaudeAdapter;
use nexum_lib::adapters::{AccountRef, AgentAdapter, ClientKind, SpawnOptions};
use nexum_lib::events::AgentEvent;
use std::path::PathBuf;
use std::time::Duration;
use uuid::Uuid;

#[tokio::test]
#[ignore]
async fn spike_claude_reads_an_image_and_a_pdf() {
    let fixtures = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/attachments");
    let dir = tempfile::tempdir().unwrap();
    let account = AccountRef {
        id: Uuid::now_v7(),
        client: ClientKind::Claude,
        config_dir: None,
    };
    let options = SpawnOptions {
        model: Some("haiku".into()),
        ..Default::default()
    };
    let mut s = ClaudeAdapter::default()
        .spawn(&account, dir.path(), options)
        .await
        .expect("spawn");
    s.session
        .send_message(
            "First: the single colour filling the image. Second: the word in the PDF. \
             Reply as two lowercase words separated by a space, nothing else.",
            &[fixtures.join("red.png"), fixtures.join("word.pdf")],
        )
        .await
        .unwrap();
    let mut text = String::new();
    loop {
        let e = tokio::time::timeout(Duration::from_secs(120), s.events.recv())
            .await
            .expect("turn finished in time")
            .expect("stream open");
        if !matches!(e, AgentEvent::TextDelta { .. }) {
            println!(
                "event: {}",
                serde_json::to_string(&e)
                    .unwrap()
                    .chars()
                    .take(300)
                    .collect::<String>()
            );
        }
        match &e {
            AgentEvent::TextDelta { text: t } => text.push_str(t),
            AgentEvent::TurnEnd { is_error, .. } => {
                assert!(!is_error, "turn failed: {text}");
                break;
            }
            _ => {}
        }
    }
    let text = text.to_lowercase();
    println!("reply: {text}");
    assert!(text.contains("red") && text.contains("pineapple"), "{text}");
    s.session.shutdown().await.unwrap();
}
