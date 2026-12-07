//! Official, no-admin install methods for each CLI (owner's rule: never sudo
//! or elevation). The table is compiled in; nothing from sync, the server or
//! the webview can change a command.
//!
//! Sources (checked 2026-12-07):
//! - Claude: https://code.claude.com/docs (install.sh refuses to run as root).
//! - Codex: https://github.com/openai/codex README; the scripts install to
//!   `~/.local/bin` (Unix) and `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin` (Windows).
//! - Gemini: https://github.com/google-gemini/gemini-cli (npm only).
//! - OpenCode: https://opencode.ai/docs; `/v2/install` installs to `~/.opencode/bin`;
//!   no Windows script, so npm there.

use super::ClientKind;
use serde::Serialize;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

/// One way to install a CLI, as shown in consent and run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Method {
    /// The vendor's install script; `command` is the exact shell text.
    Script { command: String },
    /// `npm install -g <package>`; `command` is that text.
    Npm {
        package: &'static str,
        command: String,
    },
}

/// Whether npm installs can work here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum NodeState {
    Ok,
    Missing,
    /// Node older than 20.
    Old,
    /// The global npm folder needs admin rights.
    NotWritable,
}

/// The facts about this machine that decide which method works.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Env {
    pub windows: bool,
    pub has_curl: bool,
    pub node_major: Option<u32>,
    pub npm_prefix_writable: bool,
}

/// One row of the compiled-in table.
#[derive(Debug, Clone, Copy)]
pub enum MethodSpec {
    Script(&'static str),
    Npm(&'static str),
}

impl MethodSpec {
    /// The exact command text.
    pub fn text(&self) -> String {
        match self {
            Self::Script(s) => (*s).to_string(),
            Self::Npm(p) => format!("npm install -g {p}"),
        }
    }
}

/// The install methods for `client`, in order of preference.
pub fn methods(client: ClientKind, windows: bool) -> &'static [MethodSpec] {
    use MethodSpec::{Npm, Script};
    match (client, windows) {
        (ClientKind::Claude, false) => &[Script("curl -fsSL https://claude.ai/install.sh | bash")],
        (ClientKind::Claude, true) => &[Script("irm https://claude.ai/install.ps1 | iex")],
        (ClientKind::Codex, false) => &[
            Script("curl -fsSL https://chatgpt.com/codex/install.sh | sh"),
            Npm("@openai/codex"),
        ],
        (ClientKind::Codex, true) => &[
            Script("irm https://chatgpt.com/codex/install.ps1 | iex"),
            Npm("@openai/codex"),
        ],
        (ClientKind::Gemini, _) => &[Npm("@google/gemini-cli")],
        (ClientKind::OpenCode, false) => {
            &[Script("curl -fsSL https://opencode.ai/v2/install | bash")]
        }
        (ClientKind::OpenCode, true) => &[Npm("@opencode/cli")],
    }
}

/// The first method whose precondition holds on `env`, and the Node state.
pub fn pick(client: ClientKind, env: &Env) -> (Option<Method>, NodeState) {
    let node = match env.node_major {
        None => NodeState::Missing,
        Some(v) if v < 20 => NodeState::Old,
        Some(_) if !env.npm_prefix_writable => NodeState::NotWritable,
        Some(_) => NodeState::Ok,
    };
    let method = methods(client, env.windows).iter().find_map(|m| match *m {
        // PowerShell always exists on Windows; Unix scripts are piped from curl.
        MethodSpec::Script(c) => {
            (env.windows || env.has_curl).then(|| Method::Script { command: c.into() })
        }
        MethodSpec::Npm(package) => (node == NodeState::Ok).then(|| Method::Npm {
            package,
            command: m.text(),
        }),
    });
    (method, node)
}

/// Each probe command gives up after this long.
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

/// Runs `exe args` and returns its trimmed stdout, or `None` on failure or timeout.
fn output(exe: &Path, args: &[&str]) -> Option<String> {
    use std::io::Read;
    let mut child = Command::new(exe)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    // Read on a thread so a hung `node` or `npm` cannot block the caller.
    std::thread::spawn(move || {
        let mut out = String::new();
        let _ = stdout.read_to_string(&mut out);
        let _ = tx.send(out);
    });
    let out = rx.recv_timeout(PROBE_TIMEOUT).ok();
    if out.is_none() {
        let _ = child.kill();
    }
    let ok = child.wait().ok()?.success();
    out.filter(|_| ok).map(|s| s.trim().to_string())
}

/// `v22.3.0` → 22.
fn node_major(version: &str) -> Option<u32> {
    version
        .trim_start_matches('v')
        .split('.')
        .next()?
        .parse()
        .ok()
}

/// Whether a file can be created (and removed) in `dir` without admin rights.
fn writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".nexum-write-test-{}", std::process::id()));
    let ok = std::fs::write(&probe, b"").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

/// Looks at this machine: curl, Node's version and npm's global folder.
pub fn probe() -> Env {
    let windows = cfg!(windows);
    let node_major = which::which("node")
        .ok()
        .and_then(|n| output(&n, &["--version"]))
        .and_then(|v| node_major(&v));
    let npm_prefix_writable = which::which("npm")
        .ok()
        .and_then(|n| output(&n, &["prefix", "-g"]))
        .map(|prefix| {
            let p = Path::new(&prefix);
            writable(&if windows {
                p.to_path_buf()
            } else {
                p.join("lib").join("node_modules")
            })
        })
        .unwrap_or(false);
    Env {
        windows,
        has_curl: which::which("curl").is_ok(),
        node_major,
        npm_prefix_writable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::ClientKind::{self, *};

    const ALL: [ClientKind; 4] = [Claude, Codex, Gemini, OpenCode];

    /// macOS/Linux facts.
    fn unix(curl: bool, node: Option<u32>, writable: bool) -> Env {
        Env {
            windows: false,
            has_curl: curl,
            node_major: node,
            npm_prefix_writable: writable,
        }
    }

    /// Windows facts (curl does not matter there).
    fn win(node: Option<u32>, writable: bool) -> Env {
        Env {
            windows: true,
            has_curl: false,
            node_major: node,
            npm_prefix_writable: writable,
        }
    }

    #[test]
    fn claude_unix_with_curl_is_script() {
        assert!(matches!(
            pick(Claude, &unix(true, None, false)).0,
            Some(Method::Script { .. })
        ));
    }

    #[test]
    fn claude_unix_without_curl_has_no_method() {
        assert_eq!(pick(Claude, &unix(false, None, false)).0, None);
    }

    #[test]
    fn gemini_needs_node_20() {
        assert_eq!(
            pick(Gemini, &unix(true, Some(18), true)),
            (None, NodeState::Old)
        );
    }

    #[test]
    fn gemini_needs_writable_prefix() {
        assert_eq!(
            pick(Gemini, &win(Some(22), false)),
            (None, NodeState::NotWritable)
        );
    }

    #[test]
    fn gemini_without_node_is_missing() {
        assert_eq!(
            pick(Gemini, &unix(true, None, false)),
            (None, NodeState::Missing)
        );
    }

    #[test]
    fn gemini_ok_is_npm() {
        assert!(matches!(
            pick(Gemini, &win(Some(22), true)).0,
            Some(Method::Npm {
                package: "@google/gemini-cli",
                ..
            })
        ));
    }

    #[test]
    fn opencode_windows_is_npm_not_script() {
        assert!(matches!(
            pick(OpenCode, &win(Some(22), true)).0,
            Some(Method::Npm {
                package: "@opencode/cli",
                ..
            })
        ));
    }

    #[test]
    fn codex_unix_without_curl_falls_back_to_npm() {
        assert!(matches!(
            pick(Codex, &unix(false, Some(22), true)).0,
            Some(Method::Npm {
                package: "@openai/codex",
                ..
            })
        ));
    }

    #[test]
    fn node_version_is_parsed() {
        assert_eq!(node_major("v22.3.0"), Some(22));
        assert_eq!(node_major("garbage"), None);
    }

    #[test]
    fn no_command_contains_sudo() {
        for c in ALL {
            for w in [true, false] {
                for m in methods(c, w) {
                    assert!(!m.text().contains("sudo"));
                }
            }
        }
    }
}
