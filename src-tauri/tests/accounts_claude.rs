//! `claude auth status` through a fake CLI: proves the account's isolation
//! variable reaches the CLI and that a signed-out exit code still parses.

mod common;

use nexum_lib::accounts::claude::{AccountStatus, auth_status};
use nexum_lib::adapters::{AccountRef, ClientKind};
use std::ffi::OsString;

#[tokio::test]
async fn auth_status_runs_cli_with_isolation() {
    let d = tempfile::tempdir().unwrap();
    let log = d.path().join("argv.log");
    let cfg = d.path().join("acc 1");
    let account = AccountRef {
        id: uuid::Uuid::now_v7(),
        client: ClientKind::Claude,
        config_dir: Some(cfg.clone()),
    };
    let env: Vec<(OsString, OsString)> = vec![
        ("FAKE_CLI_MODE".into(), "print".into()),
        ("FAKE_CLI_EXIT".into(), "1".into()), // the real CLI exits 1 when signed out
        (
            "FAKE_CLI_FIXTURE".into(),
            common::claude_fixture("auth_status_signed_out.json").into(),
        ),
        ("FAKE_CLI_ARGV_LOG".into(), log.clone().into()),
    ];
    let status = auth_status(&common::fake_cli(), &account, &env)
        .await
        .unwrap();
    assert_eq!(
        status,
        AccountStatus {
            signed_in: false,
            method: None
        }
    );
    let logged = std::fs::read_to_string(&log).unwrap();
    assert!(logged.contains("auth status --json"), "{logged}");
    assert!(
        logged.contains(&format!("CLAUDE_CONFIG_DIR={}", cfg.display())),
        "{logged}"
    );
}
