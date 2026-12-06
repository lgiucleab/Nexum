//! Live spike 4 (ignored by default): two Claude accounts at once.
//! Needs the secondary account signed in beforehand by the owner, in a
//! terminal, with `CLAUDE_CONFIG_DIR=<dir> claude auth login`. Run with:
//! `NEXUM_SPIKE_SECONDARY_DIR=<dir> cargo test --test spike_accounts -- --ignored --nocapture`
//!
//! Account identity is shown with the CLI's own `claude auth status`, never by
//! looking inside the config folder.

use nexum_lib::adapters::claude::ClaudeAdapter;
use nexum_lib::adapters::{AccountRef, AgentAdapter, ClientKind, SpawnOptions, Spawned};
use nexum_lib::events::AgentEvent;
use std::path::{Path, PathBuf};
use std::time::Duration;
use uuid::Uuid;

/// Runs `claude auth status --json` for an account and returns
/// (loggedIn, configDirectory, authMethod).
fn auth_status(config_dir: Option<&Path>) -> (bool, String, String) {
    let mut cmd = std::process::Command::new(
        nexum_lib::adapters::discovery::find_cli(ClientKind::Claude, None).expect("claude"),
    );
    cmd.args(["auth", "status", "--json"]);
    if let Some(d) = config_dir {
        cmd.env("CLAUDE_CONFIG_DIR", d);
    }
    let out = cmd.output().expect("auth status");
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap_or_default();
    (
        v["loggedIn"].as_bool().unwrap_or(false),
        v["configDirectory"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        v["authMethod"].as_str().unwrap_or_default().to_string(),
    )
}

/// Sends one prompt and waits for the turn to end; returns the reply text.
async fn turn(s: &mut Spawned, prompt: &str) -> String {
    s.session.send_message(prompt, &[]).await.unwrap();
    let mut text = String::new();
    loop {
        match tokio::time::timeout(Duration::from_secs(120), s.events.recv())
            .await
            .unwrap()
            .unwrap()
        {
            AgentEvent::TextDelta { text: t } => text.push_str(&t),
            AgentEvent::TurnEnd { is_error, .. } => {
                assert!(!is_error, "turn failed: {text}");
                return text;
            }
            AgentEvent::Error { message } => println!("stderr: {message}"),
            _ => {}
        }
    }
}

/// Spawns a session for `config_dir` (None = default login) in `project`.
async fn spawn(config_dir: Option<PathBuf>, project: &Path) -> Spawned {
    let account = AccountRef {
        id: Uuid::now_v7(),
        client: ClientKind::Claude,
        config_dir,
    };
    ClaudeAdapter::default()
        .spawn(&account, project, SpawnOptions::default())
        .await
        .unwrap()
}

#[tokio::test]
#[ignore]
async fn spike_two_claude_accounts() {
    let secondary = PathBuf::from(
        std::env::var_os("NEXUM_SPIKE_SECONDARY_DIR").expect("NEXUM_SPIKE_SECONDARY_DIR"),
    );
    let (a_in, a_dir, a_method) = auth_status(None);
    let (b_in, b_dir, b_method) = auth_status(Some(&secondary));
    println!("default:   loggedIn={a_in} dir={a_dir} method={a_method}");
    println!("secondary: loggedIn={b_in} dir={b_dir} method={b_method}");
    assert!(a_in && b_in, "both accounts must be signed in");
    assert_ne!(a_dir, b_dir);

    // Two projects, both accounts at the same time.
    let (p1, p2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (mut a, mut b) = tokio::join!(
        spawn(None, p1.path()),
        spawn(Some(secondary.clone()), p2.path())
    );
    let (ra, rb) = tokio::join!(
        turn(&mut a, "Reply with only the word alpha"),
        turn(&mut b, "Reply with only the word beta")
    );
    println!("two projects: default={ra:?} secondary={rb:?}");
    println!(
        "usage default={:?}\nusage secondary={:?}",
        a.session.usage(),
        b.session.usage()
    );
    a.session.shutdown().await.unwrap();
    b.session.shutdown().await.unwrap();

    // Same project folder, both accounts at the same time (phase 1 adds worktrees).
    let (mut a, mut b) = tokio::join!(
        spawn(None, p1.path()),
        spawn(Some(secondary.clone()), p1.path())
    );
    let (ra, rb) = tokio::join!(
        turn(&mut a, "Reply with only the word gamma"),
        turn(&mut b, "Reply with only the word delta")
    );
    println!("same project: default={ra:?} secondary={rb:?}");
    a.session.shutdown().await.unwrap();
    b.session.shutdown().await.unwrap();

    // The default login must be untouched afterwards.
    assert!(auth_status(None).0, "default account was signed out");
}
