//! Background limits reading: every few minutes Nexum starts the official
//! `claude` CLI out of sight, types `/usage`, reads the two percentages off
//! that screen and closes it. Nothing is spent and no credential is touched:
//! the CLI signs itself in from the account's config folder, exactly as chat
//! sessions do. Any prompt the CLI shows (the "Accessing workspace" trust
//! check, a picker) is never answered: the probe stops and skips the account.

use crate::accounts::{self, claude::auth_status};
use crate::adapters::claude::child_env;
use crate::adapters::discovery::find_cli;
use crate::adapters::pty::{PtyEvent, PtyService};
use crate::adapters::{AccountRef, ClientKind};
use crate::commands::AppState;
use crate::events::UsageInfo;
use crate::storage::{Db, now_ms};
use crate::tasks::{NewTask, TaskKind, TaskState, Tasks};
use chrono::{DateTime, Utc};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, mpsc};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

/// Why an account is not probed this round.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Skip {
    /// Only Claude Code has a limits screen Nexum reads.
    NotClaude,
    /// The latest reading is younger than `FRESH_MS`.
    Fresh,
    /// No project folder of this account exists on this device.
    NoFolder,
    /// The CLI says the account is not signed in (or cannot tell).
    SignedOut,
}

/// How one probe ended.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// Both percentages were read.
    Read(UsageInfo),
    /// The CLI showed a prompt (trust check or other); nothing was answered.
    Prompt,
    /// No usable screen within the time allowed.
    TimedOut,
    /// The CLI ended before the screen was read.
    Exited,
}

/// How long the driver waits at each step.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Wait for the input box; without it nothing is typed.
    pub ready: Duration,
    /// Wait for the percentages after typing.
    pub read: Duration,
}

/// A reading younger than this (ms) makes a probe pointless.
pub const FRESH_MS: i64 = 5 * 60 * 1000;

/// Removes terminal escape sequences, putting a space where each was (the
/// CLI moves the cursor instead of printing spaces), and collapses every run
/// of whitespace into one space.
pub fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            out.push(c);
            continue;
        }
        match chars.next() {
            // CSI: parameters, then one final byte in '@'..='~'.
            Some('[') => {
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            // OSC (window title, links): ends with BEL or ESC '\'.
            Some(']') => {
                while let Some(c) = chars.next() {
                    if c == '\x07' || (c == '\x1b' && chars.next_if_eq(&'\\').is_some()) {
                        break;
                    }
                }
            }
            _ => {}
        }
        out.push(' ');
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The first `N%` in `text` (a styled number may be followed by a space).
fn first_pct(text: &str) -> Option<f64> {
    text.match_indices('%').find_map(|(i, _)| {
        let before = text[..i].trim_end();
        let start = before
            .rfind(|c: char| !(c.is_ascii_digit() || c == '.'))
            .map_or(0, |j| j + 1);
        before[start..].parse().ok()
    })
}

/// Heading of the five-hour window on the `/usage` screen.
const SESSION: &str = "Current session";
/// Heading of the weekly window (other weekly windows start "Current week" too).
const WEEK: &str = "Current week (all models)";

/// Reads the five-hour and weekly percentages from the `/usage` screen.
/// `None` until both headings and both numbers are on screen.
pub fn parse_usage_screen(text: &str) -> Option<UsageInfo> {
    let t = strip_ansi(text);
    // The newest redraw wins; the session's number must come before the week heading.
    let s = t.rfind(SESSION)?;
    let session = &t[s..];
    let session = &session[..session.find("Current week").unwrap_or(session.len())];
    let w = t.rfind(WEEK)?;
    Some(UsageInfo {
        five_hour_pct: Some(first_pct(session)?),
        seven_day_pct: Some(first_pct(&t[w..])?),
        ..Default::default()
    })
}

/// Whether the screen shows a prompt that waits for an answer: the
/// "Accessing workspace" trust check, or any picker ("Enter to confirm").
pub fn is_prompt(text: &str) -> bool {
    let t = strip_ansi(text).to_lowercase();
    ["accessing workspace", "enter to confirm", "do you trust"]
        .iter()
        .any(|m| t.contains(m))
}

/// Whether the CLI's input box is ready for typing: its footer shows the
/// shortcuts hint or, on newer CLIs (2.1.346), the permission-mode cycle hint.
pub fn is_ready(text: &str) -> bool {
    let t = strip_ansi(text);
    (t.contains("for shortcuts") || t.contains("shift+tab to cycle")) && !is_prompt(text)
}

/// The skip rules, cheapest first: `signed_in` asks the CLI, so it runs only
/// when nothing else rules the account out. `latest_ts` is the newest
/// reading's time (ms).
pub fn skip(
    client: ClientKind,
    latest_ts: Option<i64>,
    folder: Option<&Path>,
    now_ms: i64,
    signed_in: impl FnOnce() -> bool,
) -> Option<Skip> {
    if client != ClientKind::Claude {
        Some(Skip::NotClaude)
    } else if latest_ts.is_some_and(|ts| now_ms - ts < FRESH_MS) {
        Some(Skip::Fresh)
    } else if folder.is_none() {
        Some(Skip::NoFolder)
    } else if !signed_in() {
        Some(Skip::SignedOut)
    } else {
        None
    }
}

/// The newest folder among `candidates` (most recent first) that exists here.
pub fn first_existing(candidates: Vec<PathBuf>) -> Option<PathBuf> {
    candidates.into_iter().find(|p| p.is_dir())
}

/// The folder of the account's most recently used project that exists on
/// this device. "Used" = the newest message of any of its sessions there.
pub fn recent_folder(db: &Db, account_id: Uuid) -> Option<PathBuf> {
    let paths: Vec<String> = db
        .with(|c| {
            c.prepare(
                "SELECT p.path FROM sessions s JOIN projects p ON p.id = s.project_id
                 WHERE s.account_id = ?1 AND p.path IS NOT NULL
                 GROUP BY p.id
                 ORDER BY MAX(COALESCE((SELECT MAX(m.created_at) FROM messages m
                                        WHERE m.session_id = s.id), s.created_at)) DESC",
            )?
            .query_map([account_id.to_string()], |r| r.get(0))?
            .collect()
        })
        .ok()?;
    first_existing(paths.into_iter().map(PathBuf::from).collect())
}

/// Keeps the previous reading's reset times while they are still ahead:
/// the `/usage` screen shows them only as local, formatted text.
pub fn carry_resets(new: &mut UsageInfo, prev: Option<&UsageInfo>, now: DateTime<Utc>) {
    let Some(prev) = prev else { return };
    let ahead = |t: Option<DateTime<Utc>>| t.filter(|t| *t > now);
    new.five_hour_resets_at = new.five_hour_resets_at.or(ahead(prev.five_hour_resets_at));
    new.seven_day_resets_at = new.seven_day_resets_at.or(ahead(prev.seven_day_resets_at));
}

/// Types `/usage` and Enter as two writes, so the CLI does not take them as one paste.
fn type_usage(send: &mut impl FnMut(&[u8])) {
    send(b"/usage");
    std::thread::sleep(Duration::from_millis(200));
    send(b"\r");
}

/// Drives one probe over the PTY's events: waits for the input box (or a
/// prompt), types `/usage` through `send`, and reads until both numbers are
/// in or time runs out. Closing the CLI is the caller's job.
pub fn drive(rx: &mpsc::Receiver<PtyEvent>, mut send: impl FnMut(&[u8]), t: Timing) -> Outcome {
    let start = Instant::now();
    let mut bytes = Vec::new();
    let mut typed_at: Option<Instant> = None;
    loop {
        let deadline = typed_at.map_or(start + t.ready, |at| at + t.read);
        let event = rx.recv_timeout(deadline.saturating_duration_since(Instant::now()));
        // Lossy over the whole buffer: a chunk may end inside a UTF-8 character.
        let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
        match event {
            Ok(PtyEvent::Data(d)) => {
                // Windows ConPTY shows nothing until its cursor query is answered.
                if d.windows(4).any(|w| w == b"\x1b[6n") {
                    send(b"\x1b[1;1R");
                }
                bytes.extend(d);
            }
            Ok(PtyEvent::Exit(_)) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Outcome::Exited;
            }
            // No input box in time (or no numbers after typing): give up.
            // Never type blind: Enter could accept an unknown prompt.
            Err(mpsc::RecvTimeoutError::Timeout) => return Outcome::TimedOut,
        }
        let screen = text(&bytes);
        if typed_at.is_none() {
            if is_prompt(&screen) {
                return Outcome::Prompt;
            }
            if is_ready(&screen) {
                type_usage(&mut send);
                typed_at = Some(Instant::now());
            }
        } else if let Some(u) = parse_usage_screen(&screen) {
            return Outcome::Read(u);
        }
    }
}

/// The note a limits row shows for a probe's outcome.
fn outcome_note(out: &Outcome) -> &'static str {
    match out {
        Outcome::Read(_) => "read",
        Outcome::Prompt => "prompt",
        Outcome::TimedOut => "timed_out",
        Outcome::Exited => "exited",
    }
}

/// Lists one account's round in Background tasks around `probe`: running
/// while it runs, then its outcome. A skip that concerns the user (signed
/// out, no folder) is listed as finished at once; not Claude and a fresh
/// reading list nothing, so the last outcome stays. Returns the reading.
pub fn track(
    tasks: &Tasks,
    account_id: Uuid,
    skipped: Option<Skip>,
    probe: impl FnOnce() -> Outcome,
) -> Option<UsageInfo> {
    let note = match skipped {
        Some(Skip::NotClaude | Skip::Fresh) => return None,
        Some(Skip::SignedOut) => Some("signed_out"),
        Some(Skip::NoFolder) => Some("no_folder"),
        None => None,
    };
    let id = tasks.register(NewTask {
        kind: TaskKind::Limits,
        session_id: None,
        project_id: None,
        account_id: Some(account_id),
    });
    let (note, read) = match note {
        Some(note) => (note, None),
        None => {
            let out = probe();
            let note = outcome_note(&out);
            (
                note,
                if let Outcome::Read(u) = out {
                    Some(u)
                } else {
                    None
                },
            )
        }
    };
    tasks.finish(id, TaskState::Done, Some(note.into()));
    read
}

/// Time between rounds.
const INTERVAL: Duration = Duration::from_secs(5 * 60);

/// Waits of a real probe: 6 s for the input box, 15 s for the numbers.
const REAL: Timing = Timing {
    ready: Duration::from_secs(6),
    read: Duration::from_secs(15),
};

/// Starts the background rounds. One thread probes the accounts one after
/// another, so only one probe runs at a time. Each stored reading is
/// announced as `usage://updated` with the account id.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        loop {
            round(&app);
            std::thread::sleep(INTERVAL);
        }
    });
}

/// Probes every Claude account that no skip rule rules out.
fn round(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Ok(r) = &state.0 else { return };
    let Some(cli) = find_cli(ClientKind::Claude, None) else {
        return;
    };
    let Ok(list) = accounts::list(&r.db) else {
        return;
    };
    for a in list {
        let latest = super::latest(&r.db, a.id).ok().flatten();
        let folder = recent_folder(&r.db, a.id);
        let signed_in = || {
            tauri::async_runtime::block_on(auth_status(&cli, &a.to_ref(), &[]))
                .is_ok_and(|s| s.signed_in)
        };
        let skipped = skip(
            a.client,
            latest.as_ref().map(|s| s.ts),
            folder.as_deref(),
            now_ms(),
            signed_in,
        );
        let pty = app.state::<PtyService>();
        let read = track(&r.sessions.tasks, a.id, skipped, || match &folder {
            Some(folder) => probe(&pty, &cli, &a.to_ref(), folder),
            // Not reached: without a folder `skip` says NoFolder.
            None => Outcome::Exited,
        });
        let Some(mut u) = read else { continue };
        carry_resets(&mut u, latest.as_ref().map(|s| &s.usage), Utc::now());
        if super::record(&r.db, a.id, &u, Some("probe"), None).is_ok() {
            let _ = app.emit("usage://updated", a.id);
        }
    }
}

/// Runs one probe: `claude --safe-mode` (nothing of the user's runs) in a
/// hidden 120×40 PTY in `folder`, with the account's environment as chat
/// sessions get it. Afterwards Esc, Ctrl-C twice, then a kill if still alive.
fn probe(pty: &PtyService, cli: &Path, account: &AccountRef, folder: &Path) -> Outcome {
    let (tx, rx) = mpsc::channel();
    let tx = Mutex::new(tx);
    let mut env = child_env(cli, account);
    env.push(("TERM".into(), "xterm-256color".into()));
    let Ok(id) = pty.open(
        cli,
        &["--safe-mode".into()],
        folder,
        &env,
        120,
        40,
        Box::new(move |e| {
            let _ = tx.lock().unwrap().send(e);
        }),
    ) else {
        return Outcome::Exited;
    };
    let out = drive(
        &rx,
        |b| {
            let _ = pty.write(&id, b);
        },
        REAL,
    );
    for key in [b"\x1b", b"\x03", b"\x03"] {
        let _ = pty.write(&id, key);
        std::thread::sleep(Duration::from_millis(200));
    }
    // Already gone after the Ctrl-Cs is the normal case.
    let _ = pty.kill(&id);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    const SCREEN: &str = include_str!("../../tests/fixtures/claude/usage_screen.txt");

    #[test]
    fn parses_the_recorded_screen() {
        let u = parse_usage_screen(SCREEN).unwrap();
        assert_eq!(u.five_hour_pct, Some(55.0));
        assert_eq!(u.seven_day_pct, Some(53.0));
        assert_eq!(u.five_hour_resets_at, None);
    }

    #[test]
    fn parser_tolerates_ansi_noise() {
        let noisy = "\x1b[?25l\x1b[2J\x1b[1;1HCurrent\x1b[1Csession\r\n\x1b[38;5;75m███▌\x1b[39m\r\n\x1b[1m12\x1b[22m%\x1b[0m used\r\n\
                     \x1b]0;title\x07Current\x1b[1Cweek\x1b[1C(all\x1b[1Cmodels)\r\n██\r\n\x1b[1m7%\x1b[0m used";
        let u = parse_usage_screen(noisy).unwrap();
        assert_eq!(u.five_hour_pct, Some(12.0));
        assert_eq!(u.seven_day_pct, Some(7.0));
    }

    #[test]
    fn parser_needs_both_headings() {
        assert_eq!(parse_usage_screen("Current session\n55% used"), None);
        assert_eq!(
            parse_usage_screen("Current week (all models)\n53% used"),
            None
        );
        assert_eq!(parse_usage_screen("Loading usage…"), None);
        // A heading whose number has not arrived yet does not borrow the next one.
        assert_eq!(
            parse_usage_screen("Current session\nCurrent week (all models)\n53% used"),
            None
        );
    }

    #[test]
    fn detects_the_trust_check() {
        let trust = "\x1b[1mAccessing\x1b[1Cworkspace:\x1b[0m\r\n/some/folder\r\n❯ 1. Yes, I trust this folder\r\n  2. No, exit\r\nEnter to confirm · Esc to cancel";
        assert!(is_prompt(trust));
        assert!(is_prompt("Pick a theme\nEnter to confirm"));
        assert!(!is_prompt(SCREEN));
        assert!(!is_prompt("> \n? for shortcuts"));
        assert!(is_ready("╭──╮\n│ > │\n╰──╯\n  ? for\x1b[1Cshortcuts"));
        assert!(!is_ready("Accessing workspace"));
        // The real safe-mode screen of CLI 2.1.346: no "? for shortcuts", only the mode footer.
        assert!(is_ready(include_str!(
            "../../tests/fixtures/claude/ready_screen.txt"
        )));
        // The trust check writes its hint in lower case.
        assert!(is_prompt(
            "Quick safety check\n❯ No, exit\n enter to confirm · esc to cancel"
        ));
    }

    #[test]
    fn skip_rules() {
        let dir = Path::new("/p");
        let now = 10 * FRESH_MS;
        let unasked = || panic!("signed-in check runs only when nothing else skips");
        let c = ClientKind::Claude;
        assert_eq!(
            skip(ClientKind::Codex, None, Some(dir), now, unasked),
            Some(Skip::NotClaude)
        );
        assert_eq!(
            skip(ClientKind::OpenCode, None, Some(dir), now, unasked),
            Some(Skip::NotClaude)
        );
        assert_eq!(
            skip(c, Some(now - FRESH_MS + 1), Some(dir), now, unasked),
            Some(Skip::Fresh)
        );
        assert_eq!(skip(c, None, None, now, unasked), Some(Skip::NoFolder));
        assert_eq!(
            skip(c, None, Some(dir), now, || false),
            Some(Skip::SignedOut)
        );
        assert_eq!(skip(c, Some(now - FRESH_MS), Some(dir), now, || true), None);
        assert_eq!(skip(c, None, Some(dir), now, || true), None);
    }

    #[test]
    fn recent_folder_is_an_existing_project_of_the_account() {
        let (_d, db) = crate::storage::test_db();
        let s = crate::sessions::fixture::session(&db);
        // The fixture's project folder does not exist yet.
        assert_eq!(recent_folder(&db, s.account_id), None);
        let p = crate::projects::get(&db, s.project_id).unwrap().unwrap();
        let path = p.path.unwrap();
        std::fs::create_dir_all(&path).unwrap();
        assert_eq!(recent_folder(&db, s.account_id), Some(path.clone()));
        assert_eq!(recent_folder(&db, Uuid::now_v7()), None);
        std::fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn folder_must_exist_on_this_device() {
        let d = tempfile::tempdir().unwrap();
        let gone = d.path().join("gone");
        let here = d.path().to_path_buf();
        assert_eq!(first_existing(vec![gone.clone(), here.clone()]), Some(here));
        assert_eq!(first_existing(vec![gone]), None);
        assert_eq!(first_existing(vec![]), None);
    }

    #[test]
    fn reset_times_carry_forward_only_while_ahead() {
        let now = Utc.timestamp_millis_opt(1_800_000_000_000).unwrap();
        let ahead = now + chrono::Duration::hours(2);
        let past = now - chrono::Duration::minutes(1);
        let prev = UsageInfo {
            five_hour_pct: Some(40.0),
            five_hour_resets_at: Some(ahead),
            seven_day_pct: Some(50.0),
            seven_day_resets_at: Some(past),
        };
        let mut new = UsageInfo {
            five_hour_pct: Some(55.0),
            seven_day_pct: Some(53.0),
            ..Default::default()
        };
        carry_resets(&mut new, Some(&prev), now);
        assert_eq!(new.five_hour_resets_at, Some(ahead));
        assert_eq!(new.seven_day_resets_at, None);
        assert_eq!(new.five_hour_pct, Some(55.0));
        let mut none = UsageInfo::default();
        carry_resets(&mut none, None, now);
        assert_eq!(none, UsageInfo::default());
    }

    #[test]
    fn every_outcome_and_skip_is_listed_and_finished() {
        let cases = [
            (None, Outcome::Read(UsageInfo::default()), Some("read")),
            (None, Outcome::Prompt, Some("prompt")),
            (None, Outcome::TimedOut, Some("timed_out")),
            (None, Outcome::Exited, Some("exited")),
            (Some(Skip::SignedOut), Outcome::Exited, Some("signed_out")),
            (Some(Skip::NoFolder), Outcome::Exited, Some("no_folder")),
            (Some(Skip::NotClaude), Outcome::Exited, None),
            (Some(Skip::Fresh), Outcome::Exited, None),
        ];
        for (skipped, out, note) in cases {
            let tasks = Tasks::default();
            let seen = std::sync::Arc::new(Mutex::new(Vec::new()));
            let s = seen.clone();
            tasks.set_listener(Box::new(move |l| {
                s.lock()
                    .unwrap()
                    .push(l.iter().map(|t| t.state).collect::<Vec<_>>())
            }));
            let probed = std::cell::Cell::new(false);
            let read = track(&tasks, Uuid::nil(), skipped, || {
                // While the probe runs, its row says so.
                assert_eq!(tasks.list()[0].state, TaskState::Running);
                probed.set(true);
                out.clone()
            });
            assert_eq!(probed.get(), skipped.is_none(), "{skipped:?}");
            assert_eq!(
                read.is_some(),
                matches!(out, Outcome::Read(_)) && skipped.is_none()
            );
            let list = tasks.list();
            assert_eq!(list.first().and_then(|t| t.note.as_deref()), note);
            if note.is_some() {
                assert_eq!(list[0].kind, TaskKind::Limits);
                assert_eq!(
                    *seen.lock().unwrap(),
                    [vec![TaskState::Running], vec![TaskState::Done]]
                );
            } else {
                assert!(list.is_empty());
            }
        }
    }

    /// Short waits so the driver tests run fast.
    const FAST: Timing = Timing {
        ready: Duration::from_millis(300),
        read: Duration::from_millis(600),
    };

    /// Feeds `chunks` to `drive` and returns its outcome and everything typed.
    fn run(chunks: Vec<&'static str>, close: bool) -> (Outcome, String) {
        let (tx, rx) = mpsc::channel();
        for c in chunks {
            tx.send(PtyEvent::Data(c.as_bytes().to_vec())).unwrap();
        }
        if close {
            tx.send(PtyEvent::Exit(Some(0))).unwrap();
        }
        let mut typed = Vec::new();
        let out = drive(&rx, |b| typed.extend_from_slice(b), FAST);
        drop(tx);
        (out, String::from_utf8_lossy(&typed).into())
    }

    #[test]
    fn driver_reads_the_screen_after_typing() {
        let (out, typed) = run(vec!["? for shortcuts", SCREEN], false);
        assert_eq!(typed, "/usage\r");
        let Outcome::Read(u) = out else {
            panic!("{out:?}")
        };
        assert_eq!((u.five_hour_pct, u.seven_day_pct), (Some(55.0), Some(53.0)));
    }

    #[test]
    fn driver_stops_at_the_trust_check_without_typing() {
        let (out, typed) = run(vec!["Accessing workspace:\r\n2. No, exit"], false);
        assert_eq!(out, Outcome::Prompt);
        assert_eq!(typed, "");
    }

    #[test]
    fn driver_never_types_without_the_input_box() {
        // No ready marker and no known prompt: an unknown screen gets no keys.
        let (out, typed) = run(vec!["starting…", "Something new\r\n❯ 1. Accept"], false);
        assert_eq!(out, Outcome::TimedOut);
        assert_eq!(typed, "");
    }

    #[test]
    fn driver_answers_the_cursor_query_and_notices_exit() {
        let (out, typed) = run(vec!["\x1b[6n"], true);
        assert_eq!(out, Outcome::Exited);
        assert_eq!(typed, "\x1b[1;1R");
    }
}
