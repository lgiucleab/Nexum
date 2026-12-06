//! The marketplace CLI runner against the fake CLI: a failing command
//! reports the CLI's own message.

mod common;

use nexum_lib::adapters::{AccountRef, ClientKind};
use nexum_lib::market::MarketError;
use nexum_lib::market::runner::{LIST_TIMEOUT, run_cli};
use std::ffi::OsString;

#[tokio::test]
async fn run_cli_reports_stderr_on_failure() {
    let d = tempfile::tempdir().unwrap();
    let fixture = d.path().join("out.txt");
    std::fs::write(&fixture, "some stdout\n").unwrap();
    let acc = AccountRef {
        id: uuid::Uuid::now_v7(),
        client: ClientKind::Claude,
        config_dir: None,
    };
    let env: Vec<(OsString, OsString)> = vec![
        ("FAKE_CLI_MODE".into(), "print".into()),
        ("FAKE_CLI_EXIT".into(), "1".into()),
        ("FAKE_CLI_STDERR".into(), "boom\r\n".into()),
        ("FAKE_CLI_FIXTURE".into(), fixture.into()),
    ];
    let err = run_cli(
        ClientKind::Claude,
        &common::fake_cli(),
        &acc,
        &[],
        LIST_TIMEOUT,
        &env,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(err, MarketError::Cli(ref m) if m == "boom"),
        "{err:?}"
    );
}

#[tokio::test]
async fn run_cli_returns_stderr_when_a_successful_run_printed_nothing_on_stdout() {
    // `gemini extensions list -o json` prints its JSON on stderr.
    let d = tempfile::tempdir().unwrap();
    let fixture = d.path().join("empty.txt");
    std::fs::write(&fixture, "").unwrap();
    let acc = AccountRef {
        id: uuid::Uuid::now_v7(),
        client: ClientKind::Gemini,
        config_dir: None,
    };
    let env: Vec<(OsString, OsString)> = vec![
        ("FAKE_CLI_MODE".into(), "print".into()),
        ("FAKE_CLI_STDERR".into(), "[]\r\n".into()),
        ("FAKE_CLI_FIXTURE".into(), fixture.into()),
    ];
    let out = run_cli(
        ClientKind::Gemini,
        &common::fake_cli(),
        &acc,
        &[],
        LIST_TIMEOUT,
        &env,
    )
    .await
    .unwrap();
    assert_eq!(out.trim(), "[]");
}
