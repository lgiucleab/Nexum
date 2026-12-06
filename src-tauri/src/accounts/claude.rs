//! Claude Code sign-in and status, always through the official CLI:
//! `claude auth login` runs in the built-in terminal, `claude auth status
//! --json` tells whether an account is signed in. Nexum never looks at where
//! or how the CLI keeps its login (rule 2).

use crate::adapters::claude::child_env;
use crate::adapters::{AccountRef, AdapterError};
use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// Whether an account is signed in, as the CLI reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    pub signed_in: bool,
    /// How it is signed in (e.g. `claude.ai`), when it is.
    pub method: Option<String>,
}

/// A program to start in the built-in terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchSpec {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub env: Vec<(OsString, OsString)>,
}

/// Reads `claude auth status --json` output. Only `loggedIn` and `authMethod`
/// are read; every other field (email, organization…) is ignored, never
/// logged and never stored.
pub fn parse_auth_status(json: &str) -> Result<AccountStatus, AdapterError> {
    /// The two fields Nexum reads; serde drops the rest unseen.
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Raw {
        logged_in: bool,
        auth_method: Option<String>,
    }
    let raw: Raw = serde_json::from_str(json.trim())
        .map_err(|e| AdapterError::Protocol(format!("auth status: {e}")))?;
    Ok(AccountStatus {
        signed_in: raw.logged_in,
        method: raw.auth_method.filter(|m| raw.logged_in && m != "none"),
    })
}

/// Asks the CLI whether `account` is signed in. `extra_env` is for tests.
pub async fn auth_status(
    cli: &Path,
    account: &AccountRef,
    extra_env: &[(OsString, OsString)],
) -> Result<AccountStatus, AdapterError> {
    let mut cmd = tokio::process::Command::new(cli);
    cmd.args(["auth", "status", "--json"])
        .envs(child_env(cli, account))
        .envs(extra_env.iter().cloned())
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flash
    let out = tokio::time::timeout(std::time::Duration::from_secs(10), cmd.output())
        .await
        .map_err(|_| AdapterError::Protocol("auth status timed out".into()))?
        .map_err(|e| AdapterError::Spawn(e.to_string()))?;
    // Signed out exits 1 but still prints the JSON, so the exit code is ignored.
    parse_auth_status(&String::from_utf8_lossy(&out.stdout))
}

/// The command that signs `account` in, to run in the built-in terminal.
pub fn login_command(cli: &Path, account: &AccountRef) -> LaunchSpec {
    LaunchSpec {
        program: cli.to_path_buf(),
        args: vec!["auth".into(), "login".into()],
        env: child_env(cli, account),
    }
}

/// Creates the config folder of a new account: `<data_dir>/accounts/<id>`.
pub fn new_account_dir(data_dir: &Path, id: Uuid) -> std::io::Result<PathBuf> {
    let dir = data_dir.join("accounts").join(id.to_string());
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::ClientKind;

    fn account(dir: Option<&str>) -> AccountRef {
        AccountRef {
            id: Uuid::now_v7(),
            client: ClientKind::Claude,
            config_dir: dir.map(PathBuf::from),
        }
    }

    fn env_value<'a>(spec: &'a LaunchSpec, name: &str) -> Option<&'a OsString> {
        spec.env.iter().find(|(k, _)| k == name).map(|(_, v)| v)
    }

    #[test]
    fn parses_signed_in_fixture() {
        let s = parse_auth_status(include_str!(
            "../../tests/fixtures/claude/auth_status_signed_in.json"
        ))
        .unwrap();
        assert_eq!(
            s,
            AccountStatus {
                signed_in: true,
                method: Some("claude.ai".into())
            }
        );
    }

    #[test]
    fn parses_signed_out_fixture() {
        let s = parse_auth_status(include_str!(
            "../../tests/fixtures/claude/auth_status_signed_out.json"
        ))
        .unwrap();
        assert_eq!(
            s,
            AccountStatus {
                signed_in: false,
                method: None
            }
        );
    }

    #[test]
    fn parse_rejects_garbage() {
        assert!(parse_auth_status("not json").is_err());
        assert!(parse_auth_status("{}").is_err());
    }

    #[test]
    fn login_command_keeps_unicode_path() {
        let dir = std::env::temp_dir().join("José Pérez").join("acc 1");
        let spec = login_command(Path::new("/bin/claude"), &account(dir.to_str()));
        assert_eq!(spec.program, PathBuf::from("/bin/claude"));
        assert_eq!(
            spec.args,
            vec![OsString::from("auth"), OsString::from("login")]
        );
        assert_eq!(
            env_value(&spec, "CLAUDE_CONFIG_DIR"),
            Some(&dir.into_os_string())
        );
    }

    #[test]
    fn default_account_login_sets_no_isolation() {
        let spec = login_command(Path::new("/bin/claude"), &account(None));
        assert_eq!(env_value(&spec, "CLAUDE_CONFIG_DIR"), None);
        assert!(
            env_value(&spec, "PATH").is_some(),
            "PATH with the CLI folder first"
        );
    }
}
