//! Test double for an AI CLI, used by integration tests so they run in CI
//! without a real CLI or account. Cargo builds examples for `cargo test`.
//!
//! Modes (first argument after any CLI flags is ignored; mode comes from the
//! `FAKE_CLI_MODE` environment variable):
//! - `replay` (default): for every stdin line, prints the next turn of the
//!   fixture in `FAKE_CLI_FIXTURE` (a turn ends after a `"type":"result"` line).
//! - `hang`: prints one line, then ignores stdin and sleeps forever, to test
//!   that shutdown kills a CLI that does not exit on its own.

use std::io::{BufRead, Write};

/// Entry point of the fake CLI.
fn main() {
    let mode = std::env::var("FAKE_CLI_MODE").unwrap_or_else(|_| "replay".into());
    let mut out = std::io::stdout();
    if mode == "hang" {
        writeln!(out, r#"{{"type":"system","subtype":"status"}}"#).unwrap();
        out.flush().unwrap();
        loop {
            std::thread::sleep(std::time::Duration::from_secs(60));
        }
    }
    let fixture = std::fs::read_to_string(std::env::var("FAKE_CLI_FIXTURE").expect("fixture"))
        .expect("readable fixture");
    let mut lines = fixture.lines();
    for input in std::io::stdin().lock().lines() {
        if input.is_err() {
            break;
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
