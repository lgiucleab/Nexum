//! Sign-in commands and status for every provider: which arguments each
//! CLI's login gets, that the account's isolation variables reach it, and how
//! `codex login status` is read. Gemini and OpenCode have no status command.

mod common;

use nexum_lib::accounts::claude::AccountStatus;
use nexum_lib::accounts::login::{auth_status, login_command, parse_codex_status};
use nexum_lib::adapters::{AccountRef, ClientKind};
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// An account of `client` whose config folder is `dir`.
fn account(client: ClientKind, dir: Option<&Path>) -> AccountRef {
    AccountRef {
        id: uuid::Uuid::now_v7(),
        client,
        config_dir: dir.map(Path::to_path_buf),
    }
}

/// The login arguments for `client`, as strings.
fn args(client: ClientKind) -> Vec<String> {
    login_command(Path::new("cli"), &account(client, None))
        .args
        .iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
}

/// The value of `key` in the login environment of `account`.
fn env_of(account: &AccountRef, key: &str) -> Option<OsString> {
    login_command(Path::new("cli"), account)
        .env
        .into_iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v)
}

/// Text of a Codex fixture.
fn codex_fixture(name: &str) -> String {
    std::fs::read_to_string(common::fixture("codex", &format!("market/{name}"))).unwrap()
}

#[test]
fn login_args_per_client() {
    assert_eq!(args(ClientKind::Codex), vec!["login"]);
    assert_eq!(args(ClientKind::Gemini), Vec::<String>::new());
    assert_eq!(args(ClientKind::OpenCode), vec!["auth", "login"]);
    assert_eq!(args(ClientKind::Claude), vec!["auth", "login"]);
}

#[test]
fn login_env_isolates_each_client() {
    let dir = PathBuf::from("acc");
    let codex = account(ClientKind::Codex, Some(&dir));
    assert_eq!(env_of(&codex, "CODEX_HOME"), Some(dir.clone().into()));
    let gemini = account(ClientKind::Gemini, Some(&dir));
    assert_eq!(env_of(&gemini, "GEMINI_CLI_HOME"), Some(dir.clone().into()));
    let opencode = account(ClientKind::OpenCode, Some(&dir));
    assert_eq!(
        env_of(&opencode, "XDG_DATA_HOME"),
        Some(dir.join("data").into())
    );
    // The default login: no isolation variable at all.
    let default = account(ClientKind::Codex, None);
    assert_eq!(env_of(&default, "CODEX_HOME"), None);
}

#[test]
fn codex_status_signed_in_fixture() {
    let s = parse_codex_status(&codex_fixture("login_status_signed_in.txt"), true);
    assert!(s.signed_in);
    assert_eq!(s.method.as_deref(), Some("ChatGPT"));
}

#[test]
fn codex_status_signed_out_fixture() {
    let s = parse_codex_status(&codex_fixture("login_status_signed_out.txt"), false);
    assert_eq!(
        s,
        AccountStatus {
            signed_in: false,
            method: None
        }
    );
}

#[test]
fn codex_api_key_method_never_carries_the_key() {
    let s = parse_codex_status("Logged in using an API key - sk-proj-***ABCD\n", true);
    assert!(s.signed_in);
    assert_eq!(s.method.as_deref(), Some("API key"));
}

#[tokio::test]
async fn gemini_and_opencode_status_is_unknown() {
    // A path that does not exist: nothing may be spawned for these clients.
    let cli = Path::new("/nonexistent/cli");
    for client in [ClientKind::Gemini, ClientKind::OpenCode] {
        let s = auth_status(cli, &account(client, None), &[]).await.unwrap();
        assert_eq!(s, None);
    }
}

#[tokio::test]
async fn codex_status_runs_cli_with_isolation() {
    let d = tempfile::tempdir().unwrap();
    let log = d.path().join("argv.log");
    let cfg = d.path().join("acc 1");
    let env: Vec<(OsString, OsString)> = vec![
        ("FAKE_CLI_MODE".into(), "print".into()),
        ("FAKE_CLI_EXIT".into(), "1".into()),
        (
            "FAKE_CLI_FIXTURE".into(),
            common::fixture("codex", "market/login_status_signed_out.txt").into(),
        ),
        ("FAKE_CLI_ARGV_LOG".into(), log.clone().into()),
    ];
    let s = auth_status(
        &common::fake_cli(),
        &account(ClientKind::Codex, Some(&cfg)),
        &env,
    )
    .await
    .unwrap();
    assert_eq!(s.map(|s| s.signed_in), Some(false));
    let logged = std::fs::read_to_string(&log).unwrap();
    assert!(logged.contains("login status"), "{logged}");
    assert!(
        logged.contains(&format!("CODEX_HOME={}", cfg.display())),
        "{logged}"
    );
}
