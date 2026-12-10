//! Test double for an AI CLI, used by integration tests so they run in CI
//! without a real CLI or account. Cargo builds examples for `cargo test`.
//!
//! Modes (first argument after any CLI flags is ignored; mode comes from the
//! `FAKE_CLI_MODE` environment variable):
//! - `replay` (default): for every stdin line, prints the next turn of the
//!   fixture in `FAKE_CLI_FIXTURE` (a turn ends after a `"type":"result"` line).
//!   If `FAKE_CLI_STDIN_LOG` is set, every stdin line is appended to that file
//!   so tests can check what the adapter sent.
//! - A one-shot run (`--output-format text` in the arguments, any mode but
//!   `hang`): reads all of stdin into `FAKE_CLI_STDIN_LOG`, prints the fixture.
//! - `hang`: prints one line, then ignores stdin and sleeps forever, to test
//!   that shutdown kills a CLI that does not exit on its own.
//! - `spawn-child`: starts a copy of itself in `hang` mode (like an agent
//!   starting a dev server), reports `child-pid <pid>` on stderr (and in
//!   `FAKE_CLI_CHILD_PID_LOG` when set), then hangs.
//!   Tests check that shutdown ends the whole process tree.
//! - `crash`: on the first stdin line, prints the fixture's first line and
//!   exits with code 3 (a CLI dying mid-turn).
//! - `print`: prints the whole fixture once (and `FAKE_CLI_STDERR` on
//!   stderr, when set) and exits with `FAKE_CLI_EXIT`
//!   (default 0), like a one-shot command such as `claude auth status --json`.
//! - `garbage`: like `replay`, but first prints invalid UTF-8 on stdout and
//!   stderr, to test that readers survive it.
//!
//! - `acp`: an ACP agent (JSON-RPC over stdio). For every stdin request (a
//!   line with both `method` and `id`), prints the fixture's next block: the
//!   lines up to and including the next reply (a line with `id` and `result`
//!   or `error` but no `method`), with the reply's id set to the request's.
//!   Replies and notifications from the client print nothing. A request
//!   after the last block makes it exit with code 3 (a crash mid-turn).
//!
//! `FAKE_CLI_FIXTURE` may list several fixtures separated by `;`: with
//! `FAKE_CLI_COUNTER` set to a folder path, spawn N uses entry N (the last one
//! repeats), so one test can script several CLI runs. The entry `hang`
//! switches that run to `hang` mode.
//!
//! `FAKE_CLI_START_DELAY_MS` delays the first reply of a `replay` run, to
//! widen race windows in tests.
//!
//! In every mode, if `FAKE_CLI_ARGV_LOG` is set, one line with the arguments
//! and the `CLAUDE_CONFIG_DIR` value is appended to it on startup, and if
//! `FAKE_CLI_CWD_LOG` is set, the working folder is written to it.

use std::io::{BufRead, Write};

/// Entry point of the fake CLI.
fn main() {
    let mut mode = std::env::var("FAKE_CLI_MODE").unwrap_or_else(|_| "replay".into());
    let fixture_path = pick_fixture();
    if fixture_path.as_deref() == Some("hang") {
        mode = "hang".into();
    }
    let mut out = std::io::stdout();
    if let Some(p) = std::env::var_os("FAKE_CLI_ARGV_LOG") {
        let args: Vec<String> = std::env::args().skip(1).collect();
        let cfg = std::env::var("CLAUDE_CONFIG_DIR").unwrap_or_else(|_| "<unset>".into());
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(p)
            .unwrap();
        // Other clients' isolation variables are logged only when set.
        let mut extra = String::new();
        for key in ["CODEX_HOME", "GEMINI_CLI_HOME", "XDG_CONFIG_HOME"] {
            if let Ok(v) = std::env::var(key) {
                extra.push_str(&format!(" {key}={v}"));
            }
        }
        writeln!(f, "{} | CLAUDE_CONFIG_DIR={cfg}{extra}", args.join(" ")).unwrap();
    }
    if let Some(p) = std::env::var_os("FAKE_CLI_CWD_LOG") {
        std::fs::write(p, std::env::current_dir().unwrap().display().to_string()).unwrap();
    }
    if mode == "spawn-child" {
        // Deliberately never waited on: it must outlive us unless Nexum kills the tree.
        #[allow(clippy::zombie_processes)]
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .env("FAKE_CLI_MODE", "hang")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("spawn child");
        eprintln!("child-pid {}", child.id());
        if let Some(p) = std::env::var_os("FAKE_CLI_CHILD_PID_LOG") {
            std::fs::write(p, child.id().to_string()).unwrap();
        }
        std::io::stderr().flush().unwrap();
        loop {
            std::thread::sleep(std::time::Duration::from_secs(60));
        }
    }
    if mode == "garbage" {
        out.write_all(b"\xff\xfe not utf-8\n").unwrap();
        out.flush().unwrap();
        std::io::stderr().write_all(b"\xff\xfe warning\n").unwrap();
    }
    if mode == "hang" {
        writeln!(out, r#"{{"type":"system","subtype":"status"}}"#).unwrap();
        out.flush().unwrap();
        loop {
            std::thread::sleep(std::time::Duration::from_secs(60));
        }
    }
    let fixture =
        std::fs::read_to_string(fixture_path.expect("fixture")).expect("readable fixture");
    if mode == "acp" {
        acp_replay(&fixture, &mut out);
        return;
    }
    if mode == "print" {
        out.write_all(fixture.as_bytes()).unwrap();
        out.flush().unwrap();
        if let Ok(text) = std::env::var("FAKE_CLI_STDERR") {
            std::io::stderr().write_all(text.as_bytes()).unwrap();
        }
        let code = std::env::var("FAKE_CLI_EXIT")
            .ok()
            .and_then(|c| c.parse().ok())
            .unwrap_or(0);
        std::process::exit(code);
    }
    // A one-shot run (`-p <prompt> --output-format text`): log stdin, print the fixture.
    if std::env::args()
        .collect::<Vec<_>>()
        .windows(2)
        .any(|w| w[0] == "--output-format" && w[1] == "text")
    {
        let mut input = String::new();
        std::io::Read::read_to_string(&mut std::io::stdin(), &mut input).unwrap();
        if let Some(p) = std::env::var_os("FAKE_CLI_STDIN_LOG") {
            std::fs::write(p, input).unwrap();
        }
        out.write_all(fixture.as_bytes()).unwrap();
        return;
    }
    let mut lines = fixture.lines();
    let mut log = std::env::var_os("FAKE_CLI_STDIN_LOG").map(|p| {
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(p)
            .expect("stdin log")
    });
    let mut delay: Option<u64> = std::env::var("FAKE_CLI_START_DELAY_MS")
        .ok()
        .and_then(|d| d.parse().ok());
    for input in std::io::stdin().lock().lines() {
        let Ok(input) = input else { break };
        if let Some(ms) = delay.take() {
            std::thread::sleep(std::time::Duration::from_millis(ms));
        }
        if mode == "crash" {
            writeln!(out, "{}", lines.next().unwrap_or_default()).unwrap();
            out.flush().unwrap();
            std::process::exit(3);
        }
        if let Some(f) = log.as_mut() {
            writeln!(f, "{input}").unwrap();
        }
        for line in lines.by_ref() {
            writeln!(out, "{line}").unwrap();
            if line.contains(r#""type":"result""#) {
                break;
            }
        }
        out.flush().unwrap();
    }
}

/// The fixture for this run: the `FAKE_CLI_FIXTURE` entry picked by the
/// spawn counter (see the module docs).
fn pick_fixture() -> Option<String> {
    let list = std::env::var("FAKE_CLI_FIXTURE").ok()?;
    let entries: Vec<&str> = list.split(';').collect();
    let n = match std::env::var_os("FAKE_CLI_COUNTER") {
        Some(counter) => {
            // Each run claims the lowest free number by creating its file: atomic,
            // unlike read-then-rewrite, where a concurrent run could read an empty file.
            let dir = std::path::PathBuf::from(counter);
            std::fs::create_dir_all(&dir).unwrap();
            (0..)
                .find(|i| {
                    std::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(dir.join(i.to_string()))
                        .is_ok()
                })
                .unwrap()
        }
        None => 0,
    };
    Some(entries[n.min(entries.len() - 1)].to_string())
}

/// The `acp` mode: answers each JSON-RPC request with the fixture's next block.
fn acp_replay(fixture: &str, out: &mut std::io::Stdout) {
    let is_reply = |v: &serde_json::Value| {
        v.get("method").is_none()
            && v.get("id").is_some()
            && (v.get("result").is_some() || v.get("error").is_some())
    };
    let mut blocks: Vec<Vec<serde_json::Value>> = vec![vec![]];
    for line in fixture.lines().filter(|l| !l.trim().is_empty()) {
        let v: serde_json::Value = serde_json::from_str(line).expect("fixture line is JSON");
        let reply = is_reply(&v);
        blocks.last_mut().unwrap().push(v);
        if reply {
            blocks.push(vec![]);
        }
    }
    blocks.retain(|b| !b.is_empty());
    let mut blocks = blocks.into_iter();
    let log = std::env::var_os("FAKE_CLI_STDIN_LOG");
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if let Some(p) = &log {
            let mut f = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(p)
                .unwrap();
            writeln!(f, "{line}").unwrap();
        }
        let Ok(msg) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        let (Some(_), Some(id)) = (msg.get("method"), msg.get("id")) else {
            continue;
        };
        // Out of recording: die like a CLI crashing mid-turn.
        let Some(block) = blocks.next() else {
            std::process::exit(3)
        };
        for mut v in block {
            if is_reply(&v) {
                v["id"] = id.clone();
            }
            writeln!(out, "{v}").unwrap();
        }
        out.flush().unwrap();
    }
}
