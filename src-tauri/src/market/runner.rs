//! Runs a CLI's marketplace commands for an account: through the
//! process-tree helper (a time limit kills everything the CLI started), with
//! the account's isolation environment, and with arguments as a list, never
//! through a shell. Also checks ids before they reach a command line.

use super::{MarketError, RunResult};
use crate::accounts::Account;
use crate::adapters::discovery::account_env;
use crate::adapters::{AccountRef, ClientKind};
use crate::process::{RunError, output_within};
use std::ffi::OsString;
use std::future::Future;
use std::path::Path;
use std::time::Duration;

/// Lists, details, status.
pub const LIST_TIMEOUT: Duration = Duration::from_secs(20);
/// Uninstall, enable, disable, connector and marketplace remove.
pub const CHANGE_TIMEOUT: Duration = Duration::from_secs(60);
/// Install, update, marketplace add and update (they clone repositories).
pub const INSTALL_TIMEOUT: Duration = Duration::from_secs(300);

/// Refuses an id, URL or package name that is empty, starts with `-` (a
/// catalog entry must never be read as a CLI flag) or holds a control char.
pub fn validate_id(s: &str) -> Result<(), MarketError> {
    if s.is_empty() || s.starts_with('-') || s.chars().any(char::is_control) {
        return Err(MarketError::InvalidId(
            s.chars().filter(|c| !c.is_control()).collect(),
        ));
    }
    Ok(())
}

/// Characters an id may have when it reaches a terminal: typed into a shell,
/// or as an argument of a PTY-started CLI, which on Windows is often a `.cmd`
/// shim that cmd.exe reads (so `&`, `%`, `^` or `|` must never get through).
pub fn shell_safe(id: &str) -> Result<(), MarketError> {
    validate_id(id)?;
    if id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "@._/:-".contains(c))
    {
        Ok(())
    } else {
        Err(MarketError::InvalidId(id.into()))
    }
}

/// Runs `cli args` for `account` and returns its stdout (its stderr when
/// stdout is empty). A non-zero exit
/// becomes `MarketError::Cli` with the CLI's message (stderr, else stdout).
/// `extra_env` is for tests.
pub async fn run_cli(
    client: ClientKind,
    cli: &Path,
    account: &AccountRef,
    args: &[OsString],
    timeout: Duration,
    extra_env: &[(OsString, OsString)],
) -> Result<String, MarketError> {
    let mut cmd = tokio::process::Command::new(cli);
    cmd.args(args)
        .envs(account_env(client, cli, account.config_dir.as_deref()))
        .envs(extra_env.iter().cloned());
    let out = output_within(cmd, None, timeout)
        .await
        .map_err(|e| match e {
            RunError::Timeout => MarketError::Cli("timed out".into()),
            RunError::Spawn(e) | RunError::Io(e) => MarketError::Cli(e.to_string()),
        })?;
    let stdout = String::from_utf8_lossy(&out.stdout).replace("\r\n", "\n");
    let stderr = String::from_utf8_lossy(&out.stderr).replace("\r\n", "\n");
    if out.status.success() {
        // Some CLIs print their result on stderr (`gemini extensions list`).
        return Ok(if stdout.trim().is_empty() {
            stderr
        } else {
            stdout
        });
    }
    let message = if stderr.trim().is_empty() {
        stdout
    } else {
        stderr
    };
    Err(MarketError::Cli(message.trim().to_string()))
}

/// Runs `f` for each account, one after another, and never stops early: one
/// failing account doesn't keep the others from running.
pub async fn for_each<F, Fut>(accounts: &[Account], mut f: F) -> Vec<RunResult>
where
    F: FnMut(&Account) -> Fut,
    Fut: Future<Output = Result<(), MarketError>>,
{
    let mut results = Vec::with_capacity(accounts.len());
    for a in accounts {
        let r = f(a).await;
        let shown_command = match &r {
            Err(MarketError::NeedsConfirmation(c)) => Some(c.clone()),
            _ => None,
        };
        results.push(RunResult {
            account_id: a.id,
            ok: r.is_ok(),
            message: r.err().map(|e| e.to_string()).unwrap_or_default(),
            shown_command,
        });
    }
    results
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    /// An account named `name`.
    fn account(name: &str) -> Account {
        Account {
            id: Uuid::now_v7(),
            client: ClientKind::Claude,
            name: name.into(),
            color: "#fff".into(),
            config_dir: None,
            created_at: 0,
            icon: None,
        }
    }

    #[test]
    fn validate_id_refuses_flags_and_control_chars() {
        for bad in ["-rf", "", "a\nb", "--all"] {
            assert!(validate_id(bad).is_err(), "{bad:?}");
        }
        for ok in [
            "code-review@claude-plugins-official",
            "https://github.com/x/y",
            "@scope/pkg",
        ] {
            assert!(validate_id(ok).is_ok(), "{ok:?}");
        }
    }

    #[tokio::test]
    async fn for_each_keeps_going_after_a_failure() {
        let accounts = [account("a"), account("b"), account("c")];
        let results = for_each(&accounts, |a| {
            let fail = a.name == "b";
            async move {
                if fail {
                    Err(MarketError::Cli("nope".into()))
                } else {
                    Ok(())
                }
            }
        })
        .await;
        assert_eq!(
            results.iter().map(|r| r.ok).collect::<Vec<_>>(),
            [true, false, true]
        );
        assert_eq!(results[1].message, "nope");
        assert_eq!(results[2].account_id, accounts[2].id);
    }
}
