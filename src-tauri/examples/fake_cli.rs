//! Test double for an AI CLI, used by integration tests so they run in CI
//! without a real CLI or account. Cargo builds examples for `cargo test`.
//!
//! Modes (first argument after any CLI flags is ignored; mode comes from the
//! `FAKE_CLI_MODE` environment variable):
//! - `replay` (default): for every stdin line, prints the next turn of the
//!   fixture in `FAKE_CLI_FIXTURE` (a turn ends after a `"type":"result"` line).
//!   If `FAKE_CLI_STDIN_LOG` is set, every stdin line is appended to that file
//!   so tests can check what the adapter sent.
//! - `hang`: prints one line, then ignores stdin and sleeps forever, to test
//!   that shutdown kills a CLI that does not exit on its own.
//! - `spawn-child`: starts a copy of itself in `hang` mode (like an agent
//!   starting a dev server), reports `child-pid <pid>` on stderr, then hangs.
//!   Tests check that shutdown ends the whole process tree.
//! - `crash`: on the first stdin line, prints the fixture's first line and
//!   exits with code 3 (a CLI dying mid-turn).
//! - `print`: prints the whole fixture once and exits with `FAKE_CLI_EXIT`
//!   (default 0), like a one-shot command such as `claude auth status --json`.
//! - `garbage`: like `replay`, but first prints invalid UTF-8 on stdout and
//!   stderr, to test that readers survive it.
//!
//! In every mode, if `FAKE_CLI_ARGV_LOG` is set, one line with the arguments
//! and the `CLAUDE_CONFIG_DIR` value is appended to it on startup.

use std::io::{BufRead, Write};

/// Entry point of the fake CLI.
fn main() {
    let mode = std::env::var("FAKE_CLI_MODE").unwrap_or_else(|_| "replay".into());
    let mut out = std::io::stdout();
    if let Some(p) = std::env::var_os("FAKE_CLI_ARGV_LOG") {
        let args: Vec<String> = std::env::args().skip(1).collect();
        let cfg = std::env::var("CLAUDE_CONFIG_DIR").unwrap_or_else(|_| "<unset>".into());
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(p)
            .unwrap();
        writeln!(f, "{} | CLAUDE_CONFIG_DIR={cfg}", args.join(" ")).unwrap();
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
    let fixture = std::fs::read_to_string(std::env::var("FAKE_CLI_FIXTURE").expect("fixture"))
        .expect("readable fixture");
    if mode == "print" {
        out.write_all(fixture.as_bytes()).unwrap();
        out.flush().unwrap();
        let code = std::env::var("FAKE_CLI_EXIT")
            .ok()
            .and_then(|c| c.parse().ok())
            .unwrap_or(0);
        std::process::exit(code);
    }
    let mut lines = fixture.lines();
    let mut log = std::env::var_os("FAKE_CLI_STDIN_LOG").map(|p| {
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(p)
            .expect("stdin log")
    });
    for input in std::io::stdin().lock().lines() {
        let Ok(input) = input else { break };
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
