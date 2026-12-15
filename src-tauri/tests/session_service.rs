//! SessionService against the fake CLI: history, resume, "always allow"
//! rules, usage, stale resumes and independence between sessions.

mod common;

use nexum_lib::adapters::claude::ClaudeAdapter;
use nexum_lib::adapters::{AgentAdapter, ClientKind};
use nexum_lib::events::{AgentEvent, PermissionDecision};
use nexum_lib::sessions::service::{EventSink, SessionService};
use nexum_lib::sessions::{self, NewSession, Session, messages, rules};
use nexum_lib::storage::Db;
use nexum_lib::tasks::{TaskKind, TaskState};
use nexum_lib::{accounts, projects, usage};
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// One service with one project, account and session, driving `fake_cli`.
struct Env {
    _dir: tempfile::TempDir,
    db: Arc<Db>,
    svc: SessionService,
    argv: PathBuf,
    stdin: PathBuf,
}

/// `fixtures` are the per-spawn fixture names (or `hang`).
fn env(fixtures: &[&str]) -> Env {
    env_with(fixtures, &[])
}

/// Like [`env`], with extra environment for the fake CLI.
fn env_with(fixtures: &[&str], more: &[(&str, &str)]) -> Env {
    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(Db::open(&dir.path().join("n.db"), &[7; 32]).unwrap());
    let argv = dir.path().join("argv.log");
    let stdin = dir.path().join("stdin.log");
    let list: Vec<String> = fixtures
        .iter()
        .map(|f| match f.strip_prefix('@') {
            // `@name`: a fixture the test writes into its own temp folder.
            Some(own) => dir.path().join(own).display().to_string(),
            None if *f == "hang" => "hang".into(),
            None => common::claude_fixture(f).display().to_string(),
        })
        .collect();
    let extra: Vec<(OsString, OsString)> = [
        ("FAKE_CLI_FIXTURE".into(), list.join(";").into()),
        ("FAKE_CLI_COUNTER".into(), dir.path().join("count").into()),
        ("FAKE_CLI_ARGV_LOG".into(), argv.clone().into()),
        ("FAKE_CLI_STDIN_LOG".into(), stdin.clone().into()),
    ]
    .into_iter()
    .chain(
        more.iter()
            .map(|(k, v)| (OsString::from(k), OsString::from(v))),
    )
    .collect();
    let factory = Arc::new(move |_client: ClientKind| {
        Ok(Box::new(ClaudeAdapter {
            cli_override: Some(common::fake_cli()),
            extra_env: extra.clone(),
        }) as Box<dyn AgentAdapter>)
    });
    let svc = SessionService::new(db.clone(), factory);
    Env {
        _dir: dir,
        db,
        svc,
        argv,
        stdin,
    }
}

impl Env {
    /// A new session on a new project folder with a default-login account.
    fn session(&self) -> Session {
        let folder = self._dir.path().join(uuid::Uuid::now_v7().to_string());
        std::fs::create_dir_all(&folder).unwrap();
        let p = projects::add(&self.db, &folder).unwrap();
        let a = accounts::create(&self.db, ClientKind::Claude, "Work", "#fff", None).unwrap();
        sessions::create(
            &self.db,
            NewSession {
                project_id: p.id,
                account_id: a.id,
                client: ClientKind::Claude,
                title: "t".into(),
                model: None,
                worktree_path: None,
                branch: None,
                effort: None,
                permission_mode: None,
                use_worktree: false,
                parent_session_id: None,
            },
        )
        .unwrap()
    }
}

/// A sink collecting every event it receives.
fn collector() -> (EventSink, Arc<Mutex<Vec<AgentEvent>>>) {
    let got = Arc::new(Mutex::new(Vec::new()));
    let g = got.clone();
    (
        Arc::new(move |e: &AgentEvent| g.lock().unwrap().push(e.clone())),
        got,
    )
}

/// Waits up to `secs` for `pred` to hold on the collected events.
async fn wait_for(
    got: &Arc<Mutex<Vec<AgentEvent>>>,
    secs: u64,
    pred: impl Fn(&[AgentEvent]) -> bool,
) -> bool {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(secs);
    while tokio::time::Instant::now() < deadline {
        if pred(&got.lock().unwrap()) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    false
}

fn turn_ended(n: usize) -> impl Fn(&[AgentEvent]) -> bool {
    move |es| {
        es.iter()
            .filter(|e| matches!(e, AgentEvent::TurnEnd { .. }))
            .count()
            >= n
    }
}

fn kinds(db: &Db, s: &Session) -> Vec<String> {
    messages::list(db, s.id)
        .unwrap()
        .into_iter()
        .map(|m| {
            serde_json::to_value(&m.event).unwrap()["type"]
                .as_str()
                .unwrap()
                .to_string()
        })
        .collect()
}

#[tokio::test]
async fn send_spawns_and_persists_events() {
    let e = env(&["multi_turn.jsonl"]);
    let s = e.session();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await, "no TurnEnd");
    let k = kinds(&e.db, &s);
    assert_eq!(k.first().map(String::as_str), Some("user_message"));
    assert!(
        k.contains(&"session_started".into()) && k.contains(&"turn_end".into()),
        "{k:?}"
    );
    assert_eq!(
        k.iter().filter(|x| *x == "text_delta").count(),
        1,
        "deltas combined: {k:?}"
    );
    // The stored text is everything the sink streamed.
    let streamed: String = got
        .lock()
        .unwrap()
        .iter()
        .filter_map(|e| {
            if let AgentEvent::TextDelta { text } = e {
                Some(text.clone())
            } else {
                None
            }
        })
        .collect();
    let stored = messages::list(&e.db, s.id)
        .unwrap()
        .into_iter()
        .find_map(|m| match m.event {
            AgentEvent::TextDelta { text } => Some(text),
            _ => None,
        });
    assert_eq!(stored, Some(streamed));
    let after = sessions::get(&e.db, s.id).unwrap().unwrap();
    assert_eq!(
        after.cli_session_id.as_deref(),
        Some("a3f1a58a-747b-4804-a9f4-5fd38450585f")
    );
    assert_eq!(after.status, sessions::SessionStatus::Idle);
}

#[tokio::test]
async fn send_after_exit_resumes() {
    let e = env(&["multi_turn.jsonl", "resume.jsonl"]);
    let s = e.session();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink.clone()).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await);
    e.svc.stop(s.id).await.unwrap();
    assert_eq!(
        sessions::get(&e.db, s.id).unwrap().unwrap().status,
        sessions::SessionStatus::Stopped
    );
    e.svc.send(s.id, "continue", sink).await.unwrap();
    assert!(
        wait_for(&got, 10, turn_ended(2)).await,
        "resumed turn did not end"
    );
    let argv = std::fs::read_to_string(&e.argv).unwrap();
    let lines: Vec<&str> = argv.lines().collect();
    assert_eq!(lines.len(), 2, "{argv}");
    assert!(!lines[0].contains("--resume"));
    assert!(
        lines[1].contains("--resume a3f1a58a-747b-4804-a9f4-5fd38450585f"),
        "{argv}"
    );
}

#[tokio::test]
async fn always_allow_rule_auto_answers() {
    let e = env(&["@perm.jsonl"]);
    let s = e.session();
    // The recording writes /PROJECT/perm.txt: point it inside this project.
    let folder = projects::get(&e.db, s.project_id)
        .unwrap()
        .unwrap()
        .path
        .unwrap();
    let inside = serde_json::to_string(&folder.join("perm.txt")).unwrap();
    let fixture = std::fs::read_to_string(common::claude_fixture("perm_allow.jsonl")).unwrap();
    std::fs::write(
        e._dir.path().join("perm.jsonl"),
        fixture.replace("\"/PROJECT/perm.txt\"", &inside),
    )
    .unwrap();
    rules::add(&e.db, s.project_id, ClientKind::Claude, "Write", "*").unwrap();
    let (sink, got) = collector();
    e.svc.send(s.id, "write perm.txt", sink).await.unwrap();
    assert!(
        wait_for(&got, 10, turn_ended(1)).await,
        "{:?}",
        got.lock().unwrap()
    );
    let events = got.lock().unwrap().clone();
    // Live events match what is stored: the request, then its automatic answer.
    let request = events
        .iter()
        .position(|e| matches!(e, AgentEvent::PermissionRequest { .. }));
    let answer = events.iter().position(|e| {
        matches!(
            e,
            AgentEvent::PermissionAnswered {
                automatic: true,
                ..
            }
        )
    });
    assert!(
        matches!((request, answer), (Some(r), Some(a)) if r < a),
        "{events:?}"
    );
    let sent = std::fs::read_to_string(&e.stdin).unwrap();
    assert!(
        sent.contains("control_response") && sent.contains("\"allow\""),
        "{sent}"
    );
}

#[tokio::test]
async fn usage_is_recorded() {
    let e = env(&["multi_turn.jsonl"]);
    let s = e.session();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await);
    assert!(usage::latest(&e.db, s.account_id).unwrap().is_some());
}

#[tokio::test]
async fn stale_resume_starts_fresh() {
    let e = env(&["resume_missing.jsonl", "multi_turn.jsonl"]);
    let s = e.session();
    sessions::set_cli_session_id(&e.db, s.id, Some("0199a0e2-0000-7000-8000-000000000000"))
        .unwrap();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink).await.unwrap();
    assert!(
        wait_for(&got, 10, |es| es.iter().any(|e| matches!(
            e,
            AgentEvent::TurnEnd {
                is_error: false,
                ..
            }
        )))
        .await
    );
    let after = sessions::get(&e.db, s.id).unwrap().unwrap();
    assert_eq!(
        after.cli_session_id.as_deref(),
        Some("a3f1a58a-747b-4804-a9f4-5fd38450585f")
    );
    let stored = messages::list(&e.db, s.id).unwrap();
    assert!(stored.iter().any(|m| matches!(&m.event, AgentEvent::Error { message } if message.contains("No conversation found"))));
    let argv = std::fs::read_to_string(&e.argv).unwrap();
    let lines: Vec<&str> = argv.lines().collect();
    assert!(lines[0].contains("--resume 0199a0e2"), "{argv}");
    assert!(!lines[1].contains("--resume"), "{argv}");
}

#[tokio::test]
async fn sessions_do_not_block_each_other() {
    let e = env(&["hang", "multi_turn.jsonl"]);
    let (a, b) = (e.session(), e.session());
    let (sink_a, _) = collector();
    e.svc.send(a.id, "hang", sink_a).await.unwrap();
    // The fake CLIs pick their script by start order: let A start first.
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while std::fs::read_to_string(&e.argv)
        .map(|l| l.lines().count())
        .unwrap_or(0)
        < 1
    {
        assert!(std::time::Instant::now() < deadline, "A never started");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let (sink_b, got_b) = collector();
    tokio::time::timeout(Duration::from_secs(5), e.svc.send(b.id, "hi", sink_b))
        .await
        .expect("send B blocked")
        .unwrap();
    assert!(wait_for(&got_b, 5, turn_ended(1)).await, "B never finished");
    e.svc.shutdown_all().await;
}

#[tokio::test]
async fn shutdown_all_stops_every_session() {
    let e = env(&["hang", "hang"]);
    let (a, b) = (e.session(), e.session());
    for s in [&a, &b] {
        let (sink, _) = collector();
        e.svc.send(s.id, "hang", sink).await.unwrap();
    }
    tokio::time::timeout(Duration::from_secs(10), e.svc.shutdown_all())
        .await
        .expect("shutdown_all hung");
    for s in [&a, &b] {
        assert_eq!(
            sessions::get(&e.db, s.id).unwrap().unwrap().status,
            sessions::SessionStatus::Stopped
        );
    }
}

#[tokio::test]
async fn stop_then_send_keeps_the_new_turn() {
    // The resumed run answers late, so the stopped process's exit is handled
    // while the new turn is starting.
    let e = env_with(
        &["multi_turn.jsonl", "resume.jsonl", "multi_turn.jsonl"],
        &[("FAKE_CLI_START_DELAY_MS", "300")],
    );
    let s = e.session();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await);
    e.svc.stop(s.id).await.unwrap();
    let (sink2, got2) = collector();
    e.svc.send(s.id, "continue", sink2.clone()).await.unwrap();
    assert!(
        wait_for(&got2, 10, turn_ended(1)).await,
        "new turn never ended"
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(
        !got2
            .lock()
            .unwrap()
            .iter()
            .any(|e| matches!(e, AgentEvent::Exited { .. })),
        "old exit leaked into the new turn"
    );
    assert_eq!(
        sessions::get(&e.db, s.id).unwrap().unwrap().status,
        sessions::SessionStatus::Idle
    );
    // The new process is still the session's: another message reuses it.
    e.svc.send(s.id, "more", sink2).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(
        std::fs::read_to_string(&e.argv).unwrap().lines().count(),
        2,
        "a third process was started"
    );
}

#[tokio::test]
async fn streamed_text_is_stored_without_a_turn_end() {
    // The CLI streams part of a reply and then goes quiet (Nexum could be
    // killed now): the text must already be in the history.
    let e = env(&["partial_reply.jsonl"]);
    let s = e.session();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink).await.unwrap();
    assert!(
        wait_for(&got, 5, |es| es
            .iter()
            .any(|e| matches!(e, AgentEvent::TextDelta { .. })))
        .await
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    loop {
        let stored = messages::list(&e.db, s.id).unwrap();
        if stored
            .iter()
            .any(|m| matches!(m.event, AgentEvent::TextDelta { .. }))
        {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "streamed text never stored"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    e.svc.shutdown_all().await;
}

#[tokio::test]
async fn always_allow_rule_skips_files_outside_the_project() {
    // The recording writes /PROJECT/perm.txt, which is outside this project.
    let e = env(&["perm_allow.jsonl"]);
    let s = e.session();
    rules::add(&e.db, s.project_id, ClientKind::Claude, "Write", "*").unwrap();
    let (sink, got) = collector();
    e.svc.send(s.id, "write perm.txt", sink).await.unwrap();
    assert!(
        wait_for(&got, 10, |es| es
            .iter()
            .any(|e| matches!(e, AgentEvent::PermissionRequest { .. })))
        .await,
        "an outside write must still ask"
    );
    e.svc.shutdown_all().await;
}

#[tokio::test]
async fn set_options_restarts_with_new_flags() {
    let e = env(&["multi_turn.jsonl", "resume.jsonl"]);
    let s = e.session();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink.clone()).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await);
    e.svc
        .set_options(s.id, None, Some("low".into()), None)
        .await
        .unwrap();
    e.svc.send(s.id, "continue", sink).await.unwrap();
    assert!(
        wait_for(&got, 10, turn_ended(2)).await,
        "second turn did not end"
    );
    let argv = std::fs::read_to_string(&e.argv).unwrap();
    let lines: Vec<&str> = argv.lines().collect();
    assert_eq!(lines.len(), 2, "the live process was not restarted: {argv}");
    assert!(lines[0].contains("--effort medium"), "{argv}");
    assert!(lines[1].contains("--effort low"), "{argv}");
    assert!(lines[1].contains("--resume"), "{argv}");
}

#[tokio::test]
async fn stop_tells_the_ui_the_cli_exited() {
    let e = env(&["multi_turn.jsonl"]);
    let s = e.session();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await);
    e.svc.stop(s.id).await.unwrap();
    // Without Exited the live chat keeps open permission cards clickable.
    assert!(
        wait_for(&got, 10, |es| es
            .iter()
            .any(|e| matches!(e, AgentEvent::Exited { .. })))
        .await,
        "{:?}",
        got.lock().unwrap()
    );
}

#[tokio::test]
async fn open_cli_stops_chat_and_records_id() {
    let e = env(&["multi_turn.jsonl"]);
    let s = e.session();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await);
    let launch = e.svc.open_cli(s.id).await.unwrap();
    let after = sessions::get(&e.db, s.id).unwrap().unwrap();
    assert_eq!(after.mode, sessions::SessionMode::Cli);
    assert_eq!(
        after.status,
        sessions::SessionStatus::Stopped,
        "chat process not stopped"
    );
    let id = after.cli_session_id.expect("cli id kept");
    let args: Vec<String> = launch
        .spec
        .args
        .iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    assert_eq!(&args[..2], ["--resume", id.as_str()]);
    assert!(
        kinds(&e.db, &s).iter().any(|k| k == "cli_view"),
        "{:?}",
        kinds(&e.db, &s)
    );
}

#[tokio::test]
async fn open_cli_on_a_new_session_records_a_session_id() {
    let e = env(&[]);
    let s = e.session();
    let launch = e.svc.open_cli(s.id).await.unwrap();
    let id = sessions::get(&e.db, s.id)
        .unwrap()
        .unwrap()
        .cli_session_id
        .expect("id recorded");
    let args: Vec<String> = launch
        .spec
        .args
        .iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    assert_eq!(&args[..2], ["--session-id", id.as_str()]);
    assert!(uuid::Uuid::parse_str(&id).is_ok());
}

#[tokio::test]
async fn chat_send_is_refused_while_cli_view_is_open() {
    let e = env(&["resume.jsonl"]);
    let s = e.session();
    e.svc.open_cli(s.id).await.unwrap();
    let (sink, got) = collector();
    let err = e.svc.send(s.id, "hi", sink.clone()).await.unwrap_err();
    assert_eq!(err.code(), "session.in_cli_view");
    e.svc.close_cli(s.id, None).await.unwrap();
    assert_eq!(
        sessions::get(&e.db, s.id).unwrap().unwrap().mode,
        sessions::SessionMode::Chat
    );
    e.svc.send(s.id, "hi", sink).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await);
    let argv = std::fs::read_to_string(&e.argv).unwrap();
    assert!(argv.contains("--resume"), "{argv}");
}

#[tokio::test]
async fn a_stale_cli_exit_does_not_unlock_a_newer_cli_view() {
    let e = env(&["resume.jsonl"]);
    let s = e.session();
    let first = e.svc.open_cli(s.id).await.unwrap();
    let second = e.svc.open_cli(s.id).await.unwrap();
    // The first PTY's exit arrives after the second view opened.
    e.svc.close_cli(s.id, Some(first.token)).await.unwrap();
    let (sink, _got) = collector();
    let err = e.svc.send(s.id, "hi", sink).await.unwrap_err();
    assert_eq!(err.code(), "session.in_cli_view");
    e.svc.close_cli(s.id, Some(second.token)).await.unwrap();
    assert_eq!(
        sessions::get(&e.db, s.id).unwrap().unwrap().mode,
        sessions::SessionMode::Chat
    );
}

/// Runs git in `dir` for test setup, with a local identity only.
fn git(dir: &std::path::Path, args: &[&str]) {
    let out = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

impl Env {
    /// A project folder that is a git repository (with one commit unless
    /// `unborn`), an account, and a `NewSession` for them asking for a worktree.
    fn worktree_request(&self, unborn: bool) -> NewSession {
        let folder = self._dir.path().join(uuid::Uuid::now_v7().to_string());
        std::fs::create_dir_all(&folder).unwrap();
        git(&folder, &["init", "-q", "-b", "main"]);
        git(&folder, &["config", "user.name", "Nexum Test"]);
        git(&folder, &["config", "user.email", "test@example.invalid"]);
        git(&folder, &["config", "commit.gpgsign", "false"]);
        if !unborn {
            std::fs::write(folder.join("a.txt"), "a\n").unwrap();
            git(&folder, &["add", "-A"]);
            git(&folder, &["commit", "-q", "-m", "first"]);
        }
        let p = projects::add(&self.db, &folder).unwrap();
        let a = accounts::create(&self.db, ClientKind::Claude, "Work", "#fff", None).unwrap();
        NewSession {
            project_id: p.id,
            account_id: a.id,
            client: ClientKind::Claude,
            title: "Fix the thing".into(),
            model: None,
            worktree_path: None,
            branch: None,
            effort: None,
            permission_mode: None,
            use_worktree: true,
            parent_session_id: None,
        }
    }

    /// Entries in `<data dir>/worktrees` (missing folder = none).
    fn worktree_entries(&self) -> usize {
        std::fs::read_dir(self._dir.path().join("worktrees")).map_or(0, |d| d.count())
    }
}

#[tokio::test]
async fn create_with_worktree_records_path_and_branch() {
    let dir_log = tempfile::tempdir().unwrap();
    let cwd_log = dir_log.path().join("cwd.log");
    let e = env_with(
        &["multi_turn.jsonl"],
        &[("FAKE_CLI_CWD_LOG", cwd_log.to_str().unwrap())],
    );
    let s = e
        .svc
        .create(e.worktree_request(false), e._dir.path())
        .await
        .unwrap();
    let wt = s.worktree_path.clone().expect("worktree path");
    assert!(wt.starts_with(e._dir.path().join("worktrees")), "{wt:?}");
    assert!(wt.join("a.txt").exists());
    assert_eq!(s.branch.as_deref(), Some("nexum/fix-the-thing"));
    assert_eq!(
        sessions::get(&e.db, s.id).unwrap().unwrap().worktree_path,
        Some(wt.clone())
    );
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await, "no TurnEnd");
    let cwd = std::fs::read_to_string(&cwd_log).unwrap();
    assert_eq!(
        PathBuf::from(cwd.trim()).canonicalize().unwrap(),
        wt.canonicalize().unwrap()
    );
}

#[tokio::test]
async fn failed_worktree_creates_no_session() {
    let e = env(&[]);
    let req = e.worktree_request(true);
    let project = req.project_id;
    let err = e.svc.create(req, e._dir.path()).await.unwrap_err();
    assert_eq!(err.code(), "git.failed");
    assert!(sessions::list(&e.db, project).unwrap().is_empty());
    assert_eq!(e.worktree_entries(), 0);
}

#[tokio::test]
async fn delete_worktree_refuses_busy_session() {
    let e = env(&["hang"]);
    let s = e
        .svc
        .create(e.worktree_request(false), e._dir.path())
        .await
        .unwrap();
    let wt = s.worktree_path.clone().unwrap();
    let (sink, _got) = collector();
    e.svc.send(s.id, "hang", sink).await.unwrap();
    assert_eq!(
        e.svc.delete_worktree(s.id).await.unwrap_err().code(),
        "session.busy"
    );
    assert!(wt.exists());
    e.svc.stop(s.id).await.unwrap();
    e.svc.open_cli(s.id).await.unwrap();
    assert_eq!(
        e.svc.delete_worktree(s.id).await.unwrap_err().code(),
        "session.busy"
    );
    assert!(wt.exists());
}

#[tokio::test]
async fn delete_worktree_clears_session_fields() {
    let e = env(&["multi_turn.jsonl"]);
    let s = e
        .svc
        .create(e.worktree_request(false), e._dir.path())
        .await
        .unwrap();
    let wt = s.worktree_path.clone().unwrap();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await, "no TurnEnd");
    e.svc.stop(s.id).await.unwrap();
    e.svc.delete_worktree(s.id).await.unwrap();
    let after = sessions::get(&e.db, s.id).unwrap().unwrap();
    assert_eq!(
        (after.worktree_path, after.branch, after.cli_session_id),
        (None, None, None)
    );
    assert!(!wt.exists());
}

#[tokio::test]
async fn write_commit_message_returns_cli_text() {
    let e = env(&["commit_message.txt"]);
    let s = e
        .svc
        .create(e.worktree_request(false), e._dir.path())
        .await
        .unwrap();
    std::fs::write(s.worktree_path.as_ref().unwrap().join("a.txt"), "changed\n").unwrap();
    let msg = e.svc.write_commit_message(s.id).await.unwrap();
    assert_eq!(
        msg,
        "Fix PATH lookup when launched from Finder\n\nRead the login shell's PATH at startup."
    );
    let stdin = std::fs::read_to_string(&e.stdin).unwrap();
    assert!(stdin.contains("+changed"), "{stdin}");
    let argv = std::fs::read_to_string(&e.argv).unwrap();
    assert!(argv.contains("--output-format text"), "{argv}");
    // The run is listed in Background tasks, done, under its chat.
    let task = &e.svc.tasks.list()[0];
    assert_eq!(task.kind, TaskKind::CommitMessage);
    assert_eq!(task.state, TaskState::Done);
    assert_eq!(
        (task.session_id, task.project_id),
        (Some(s.id), Some(s.project_id))
    );
}

#[tokio::test]
async fn stop_cancels_a_one_shot() {
    let e = env(&["hang"]);
    let s = e
        .svc
        .create(e.worktree_request(false), e._dir.path())
        .await
        .unwrap();
    std::fs::write(s.worktree_path.as_ref().unwrap().join("a.txt"), "changed\n").unwrap();
    let stop = async {
        loop {
            if let Some(t) = e.svc.tasks.list().first() {
                assert!(e.svc.tasks.stop(t.id));
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    let (msg, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(e.svc.write_commit_message(s.id), stop)
    })
    .await
    .expect("the stop ended the run");
    assert_eq!(msg.unwrap_err().code(), "task.stopped");
    assert_eq!(e.svc.tasks.list()[0].state, TaskState::Stopped);
}

#[tokio::test]
async fn write_commit_message_without_changes() {
    let e = env(&["commit_message.txt"]);
    let s = e
        .svc
        .create(e.worktree_request(false), e._dir.path())
        .await
        .unwrap();
    let err = e.svc.write_commit_message(s.id).await.unwrap_err();
    assert_eq!(err.code(), "git.no_changes");
    assert!(!e._dir.path().join("count").exists(), "the CLI ran");
}

#[tokio::test]
async fn worktree_for_a_subfolder_project_starts_in_the_subfolder() {
    let e = env(&[]);
    let req = e.worktree_request(false);
    let root = projects::get(&e.db, req.project_id)
        .unwrap()
        .unwrap()
        .path
        .unwrap();
    std::fs::create_dir_all(root.join("packages/app")).unwrap();
    std::fs::write(root.join("packages/app/main.rs"), "fn main() {}\n").unwrap();
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-q", "-m", "app"]);
    let sub = projects::add(&e.db, &root.join("packages/app")).unwrap();
    let req = NewSession {
        project_id: sub.id,
        ..req
    };
    let s = e.svc.create(req, e._dir.path()).await.unwrap();
    let wt = s.worktree_path.clone().unwrap();
    assert!(wt.ends_with("packages/app"), "{wt:?}");
    assert!(wt.join("main.rs").exists());
    e.svc.delete_worktree(s.id).await.unwrap();
    assert_eq!(e.worktree_entries(), 0);
}

#[tokio::test]
async fn continue_here_creates_session_with_summary() {
    let e = env(&["commit_message.txt"]);
    let old = e.session();
    messages::append(
        &e.db,
        old.id,
        "user",
        &AgentEvent::UserMessage {
            text: "Fix the rail".into(),
            attachments: vec![],
            from: None,
        },
    )
    .unwrap();
    messages::append(
        &e.db,
        old.id,
        "assistant",
        &AgentEvent::TextDelta {
            text: "Done, ".into(),
        },
    )
    .unwrap();
    messages::append(
        &e.db,
        old.id,
        "assistant",
        &AgentEvent::TextDelta {
            text: "it works.".into(),
        },
    )
    .unwrap();
    let other = accounts::create(&e.db, ClientKind::Claude, "Home", "#000", None).unwrap();

    let (new, text) = e.svc.continue_here(old.id, other.id).await.unwrap();

    assert_ne!(new.id, old.id);
    assert_eq!((new.project_id, new.account_id), (old.project_id, other.id));
    assert_eq!(new.origin_device, None);
    // The fake CLI's one-shot answer is the summary, under the prefix.
    assert!(
        text.starts_with("Context from a conversation on another device:\n\nFix PATH lookup"),
        "{text}"
    );
    let stdin = std::fs::read_to_string(&e.stdin).unwrap();
    assert!(
        stdin.contains("User: Fix the rail\n\nAssistant: Done, it works."),
        "{stdin}"
    );
    assert_eq!(sessions::list(&e.db, old.project_id).unwrap().len(), 2);
}

#[tokio::test]
async fn hand_off_keeps_the_worktree_and_marks_the_old_chat() {
    let e = env(&["commit_message.txt"]);
    let old = e
        .svc
        .create(e.worktree_request(false), e._dir.path())
        .await
        .unwrap();
    let other = accounts::create(&e.db, ClientKind::Codex, "Codex", "#000", None).unwrap();

    let (new, text) = e.svc.hand_off(old.id, other.id).await.unwrap();

    assert_eq!((new.account_id, new.client), (other.id, ClientKind::Codex));
    assert_eq!(
        (&new.worktree_path, &new.branch),
        (&old.worktree_path, &old.branch)
    );
    assert!(
        text.starts_with("Context from a conversation on another account:\n\n"),
        "{text}"
    );
    let argv = std::fs::read_to_string(&e.argv).unwrap();
    assert!(argv.contains("another account"), "{argv}");
    let old = sessions::get(&e.db, old.id).unwrap().unwrap();
    assert_eq!(old.handed_to, Some(new.id));
}

#[tokio::test]
async fn shared_worktree_waits_for_every_chat_and_clears_them_all() {
    let e = env(&["commit_message.txt", "hang"]);
    let old = e
        .svc
        .create(e.worktree_request(false), e._dir.path())
        .await
        .unwrap();
    let wt = old.worktree_path.clone().unwrap();
    let other = accounts::create(&e.db, ClientKind::Claude, "Home", "#000", None).unwrap();
    let (new, _) = e.svc.hand_off(old.id, other.id).await.unwrap();
    let (sink, _got) = collector();
    e.svc.send(new.id, "hang", sink).await.unwrap();
    assert_eq!(
        e.svc.delete_worktree(old.id).await.unwrap_err().code(),
        "session.busy"
    );
    assert!(wt.exists());
    e.svc.stop(new.id).await.unwrap();
    e.svc.delete_worktree(old.id).await.unwrap();
    assert!(!wt.exists());
    for id in [old.id, new.id] {
        assert_eq!(
            sessions::get(&e.db, id).unwrap().unwrap().worktree_path,
            None
        );
    }
}

#[tokio::test]
async fn hand_off_ends_the_old_chats_idle_cli_so_the_worktree_can_go() {
    let e = env(&["multi_turn.jsonl", "commit_message.txt"]);
    let old = e
        .svc
        .create(e.worktree_request(false), e._dir.path())
        .await
        .unwrap();
    let (sink, got) = collector();
    e.svc.send(old.id, "hi", sink).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await, "no TurnEnd");
    let other = accounts::create(&e.db, ClientKind::Claude, "Home", "#000", None).unwrap();
    let (new, _) = e.svc.hand_off(old.id, other.id).await.unwrap();
    e.svc.delete_worktree(new.id).await.unwrap();
    assert_eq!(
        sessions::get(&e.db, old.id).unwrap().unwrap().worktree_path,
        None
    );
}

#[tokio::test]
async fn hand_off_is_refused_mid_turn() {
    let e = env(&["hang"]);
    let old = e.session();
    let (sink, _got) = collector();
    e.svc.send(old.id, "hang", sink).await.unwrap();
    let other = accounts::create(&e.db, ClientKind::Claude, "Home", "#000", None).unwrap();
    assert_eq!(
        e.svc.hand_off(old.id, other.id).await.unwrap_err().code(),
        "session.busy"
    );
}

#[tokio::test]
async fn send_with_attachments_stores_and_forwards_them() {
    let e = env(&["multi_turn.jsonl"]);
    let s = e.session();
    let png = e._dir.path().join("shot.png");
    std::fs::write(&png, b"\x89PNG\r\n\x1a\nrest").unwrap();
    let att = nexum_lib::attachments::AttachmentRef {
        name: "shot.png".into(),
        mime: "image/png".into(),
        path: Some(png),
    };
    let (sink, got) = collector();
    e.svc
        .send_with(s.id, "look", vec![att.clone()], sink)
        .await
        .unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await, "no TurnEnd");
    let first = messages::list(&e.db, s.id).unwrap().remove(0).event;
    assert!(
        matches!(&first, AgentEvent::UserMessage { attachments, .. } if attachments == &[att]),
        "{first:?}"
    );
    // The CLI got the image as a content block, before the text.
    let sent = std::fs::read_to_string(&e.stdin).unwrap();
    assert!(sent.contains("\"type\":\"image\""), "{sent}");
}

#[tokio::test]
async fn subscribers_see_every_event_with_its_session() {
    let e = env(&["multi_turn.jsonl"]);
    let s = e.session();
    let mut rx = e.svc.subscribe();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await, "no TurnEnd");
    let mut seen = Vec::new();
    while let Ok((id, ev)) = rx.try_recv() {
        assert_eq!(id, s.id);
        seen.push(ev);
    }
    assert!(
        matches!(seen.first(), Some(AgentEvent::UserMessage { .. })),
        "{seen:?}"
    );
    assert!(
        seen.iter().any(|e| matches!(e, AgentEvent::TurnEnd { .. })),
        "{seen:?}"
    );
}

#[tokio::test]
async fn waiting_reflects_pending_permissions() {
    let e = env(&["@perm.jsonl"]);
    let s = e.session();
    let folder = projects::get(&e.db, s.project_id)
        .unwrap()
        .unwrap()
        .path
        .unwrap();
    let inside = serde_json::to_string(&folder.join("perm.txt")).unwrap();
    let fixture = std::fs::read_to_string(common::claude_fixture("perm_allow.jsonl")).unwrap();
    std::fs::write(
        e._dir.path().join("perm.jsonl"),
        fixture.replace("\"/PROJECT/perm.txt\"", &inside),
    )
    .unwrap();
    assert!(!e.svc.waiting(s.id));
    let (sink, got) = collector();
    e.svc.send(s.id, "write perm.txt", sink).await.unwrap();
    let asked = |es: &[AgentEvent]| {
        es.iter()
            .any(|e| matches!(e, AgentEvent::PermissionRequest { .. }))
    };
    assert!(wait_for(&got, 10, asked).await);
    assert!(e.svc.waiting(s.id));
    let id = got.lock().unwrap().iter().find_map(|e| match e {
        AgentEvent::PermissionRequest { id, .. } => Some(id.clone()),
        _ => None,
    });
    e.svc
        .answer_permission(s.id, id.as_deref().unwrap(), PermissionDecision::Allow)
        .await
        .unwrap();
    assert!(!e.svc.waiting(s.id));
    // The phone and the desktop can both answer: the second one is told so.
    let again = e
        .svc
        .answer_permission(s.id, id.as_deref().unwrap(), PermissionDecision::Deny)
        .await
        .unwrap_err();
    assert_eq!(again.code(), "session.already_answered");
}

#[tokio::test]
async fn a_team_agents_first_message_carries_its_brief_and_sender() {
    use nexum_lib::teams::{self, Role, Team, TeamAgent};
    let e = env(&["multi_turn.jsonl"]);
    let s = e.session();
    teams::insert(
        &e.db,
        &Team {
            id: uuid::Uuid::now_v7(),
            project_id: s.project_id,
            name: "Voice input".into(),
            auto: false,
            max_rounds: 3,
            reviews: 0,
            created_at: 0,
            agents: vec![TeamAgent {
                role: Role::Builder,
                session_id: s.id,
            }],
            handovers: vec![],
        },
    )
    .unwrap();
    let (sink, got) = collector();
    e.svc
        .send_from(s.id, "Plan: step 1", Some(Role::Planner), sink.clone())
        .await
        .unwrap();
    assert!(
        wait_for(&got, 10, turn_ended(1)).await,
        "{:?}",
        got.lock().unwrap()
    );
    e.svc
        .send_from(s.id, "now step 2", None, sink)
        .await
        .unwrap();
    assert!(
        wait_for(&got, 10, turn_ended(2)).await,
        "{:?}",
        got.lock().unwrap()
    );

    // The CLI got the brief once, before the first message only.
    let sent = std::fs::read_to_string(&e.stdin).unwrap();
    assert_eq!(sent.matches(Role::Builder.brief()).count(), 1, "{sent}");
    assert!(sent.find(Role::Builder.brief()) < sent.find("Plan: step 1"));
    // The chat stores what was sent, marked with its sender; no brief.
    let users: Vec<_> = got
        .lock()
        .unwrap()
        .iter()
        .filter_map(|e| match e {
            AgentEvent::UserMessage { text, from, .. } => Some((text.clone(), *from)),
            _ => None,
        })
        .collect();
    assert_eq!(
        users,
        vec![
            ("Plan: step 1".to_string(), Some(Role::Planner)),
            ("now step 2".to_string(), None)
        ]
    );
}

/// A New team request on `new`'s project and account, every agent on that account.
fn team_request(new: &NewSession) -> nexum_lib::teams::service::NewTeam {
    use nexum_lib::teams::{
        Role,
        service::{NewAgent, NewTeam},
    };
    NewTeam {
        project_id: new.project_id,
        name: "Voice input".into(),
        agents: Role::ALL
            .iter()
            .map(|r| NewAgent {
                role: *r,
                account_id: new.account_id,
                client: ClientKind::Claude,
                permission_mode: Some("plan".into()),
            })
            .collect(),
        auto: false,
        max_rounds: 3,
        effort: None,
        brief_from: None,
    }
}

#[tokio::test]
async fn a_team_shares_one_worktree_and_bad_requests_leave_nothing() {
    use nexum_lib::teams::{self, Role, service};
    let e = env(&[]);
    let req = e.worktree_request(false);
    let team = service::create(
        &e.svc,
        &e.db,
        e._dir.path(),
        |_| collector().0,
        team_request(&req),
    )
    .await
    .unwrap();
    let sessions: Vec<_> = Role::ALL
        .iter()
        .map(|r| {
            sessions::get(&e.db, team.agent(*r).unwrap())
                .unwrap()
                .unwrap()
        })
        .collect();
    assert!(sessions[0].worktree_path.is_some());
    assert!(sessions.iter().all(|s| s.worktree_path == sessions[0].worktree_path && s.branch == sessions[0].branch));
    assert_eq!(sessions[1].title, "Voice input · Builder");
    assert_eq!(
        teams::list(&e.db, req.project_id).unwrap(),
        vec![team.clone()]
    );
    assert_eq!(e.worktree_entries(), 1);

    // An unknown account for the Builder: refused before anything is made.
    let mut bad = team_request(&req);
    bad.agents[1].account_id = uuid::Uuid::now_v7();
    assert!(
        service::create(&e.svc, &e.db, e._dir.path(), |_| collector().0, bad)
            .await
            .is_err()
    );
    assert_eq!(sessions::list(&e.db, req.project_id).unwrap().len(), 3);
    assert_eq!(e.worktree_entries(), 1);

    // Deleting the worktree ends the team; its sessions stay.
    e.svc
        .delete_worktree(team.agent(Role::Builder).unwrap())
        .await
        .unwrap();
    assert!(teams::list(&e.db, req.project_id).unwrap().is_empty());
    assert_eq!(sessions::list(&e.db, req.project_id).unwrap().len(), 3);
}

#[tokio::test]
async fn a_builders_handover_carries_the_diff_only_when_there_is_one() {
    use nexum_lib::teams::{self, HandOver, Role, service};
    let e = env(&["multi_turn.jsonl"]);
    let req = e.worktree_request(false);
    let team = service::create(
        &e.svc,
        &e.db,
        e._dir.path(),
        |_| collector().0,
        team_request(&req),
    )
    .await
    .unwrap();
    let (sink, got) = collector();
    let sinks = move |_id: uuid::Uuid| sink.clone();
    let hand = |text: &str| HandOver {
        id: uuid::Uuid::now_v7(),
        from: Role::Builder,
        to: Role::Reviewer,
        text: text.into(),
        with_diff: true,
        created_at: 0,
    };
    let first = hand("Nothing changed.");
    teams::put_handover(&e.db, team.id, &first).unwrap();
    service::send(&e.svc, &e.db, &sinks, first.id, None, None)
        .await
        .unwrap();
    assert!(
        wait_for(&got, 10, turn_ended(1)).await,
        "{:?}",
        got.lock().unwrap()
    );

    let builder = sessions::get(&e.db, team.agent(Role::Builder).unwrap())
        .unwrap()
        .unwrap();
    std::fs::write(builder.worktree_path.unwrap().join("a.txt"), "b\n").unwrap();
    let second = hand("Changed a.txt.");
    teams::put_handover(&e.db, team.id, &second).unwrap();
    service::send(
        &e.svc,
        &e.db,
        &sinks,
        second.id,
        None,
        Some("Edited: changed a.txt.".into()),
    )
    .await
    .unwrap();
    assert!(
        wait_for(&got, 10, turn_ended(2)).await,
        "{:?}",
        got.lock().unwrap()
    );

    let sent = std::fs::read_to_string(&e.stdin).unwrap();
    assert_eq!(sent.matches("```diff").count(), 1, "{sent}");
    assert!(
        sent.contains("Edited: changed a.txt.") && sent.contains("+b"),
        "{sent}"
    );
    // Both went to the Reviewer, counted as two rounds, and the cards are gone.
    let now = teams::list(&e.db, req.project_id).unwrap().remove(0);
    assert_eq!((now.reviews, now.handovers.len()), (2, 0));
}

#[tokio::test]
async fn a_team_agent_hands_over_only_once_its_queued_turns_are_done() {
    use nexum_lib::sessions::{SessionStatus, messages};
    use nexum_lib::teams::{self, Role, service};
    let e = env(&["multi_turn.jsonl"]);
    let req = e.worktree_request(false);
    let team = service::create(
        &e.svc,
        &e.db,
        e._dir.path(),
        |_| collector().0,
        team_request(&req),
    )
    .await
    .unwrap();
    let planner = team.agent(Role::Planner).unwrap();
    let say = |text: &str| AgentEvent::TextDelta { text: text.into() };
    messages::append(&e.db, planner, "assistant", &say("Plan: step 1")).unwrap();
    let (sink, _) = collector();
    let sinks = move |_id: uuid::Uuid| sink.clone();

    // A turn ended, but the owner's queued message is still being answered.
    sessions::set_status(&e.db, planner, SessionStatus::Running).unwrap();
    assert!(
        !service::on_turn_end(&e.svc, &e.db, &sinks, planner, false)
            .await
            .unwrap()
    );
    assert!(
        teams::list(&e.db, req.project_id).unwrap()[0]
            .handovers
            .is_empty()
    );

    sessions::set_status(&e.db, planner, SessionStatus::Idle).unwrap();
    assert!(
        service::on_turn_end(&e.svc, &e.db, &sinks, planner, false)
            .await
            .unwrap()
    );
    assert_eq!(
        teams::list(&e.db, req.project_id).unwrap()[0]
            .handovers
            .len(),
        1
    );
}

#[tokio::test]
async fn a_builder_turn_with_no_reply_and_no_changes_makes_no_card() {
    use nexum_lib::teams::{self, Role, service};
    let e = env(&["multi_turn.jsonl"]);
    let req = e.worktree_request(false);
    let team = service::create(
        &e.svc,
        &e.db,
        e._dir.path(),
        |_| collector().0,
        team_request(&req),
    )
    .await
    .unwrap();
    let (sink, _) = collector();
    let sinks = move |_id: uuid::Uuid| sink.clone();
    let builder = team.agent(Role::Builder).unwrap();
    assert!(
        !service::on_turn_end(&e.svc, &e.db, &sinks, builder, false)
            .await
            .unwrap()
    );
    assert!(
        teams::list(&e.db, req.project_id).unwrap()[0]
            .handovers
            .is_empty()
    );
}

#[tokio::test]
async fn the_brief_still_goes_first_when_the_first_start_had_failed() {
    use nexum_lib::sessions::messages;
    use nexum_lib::teams::Role;
    let e = env(&["multi_turn.jsonl"]);
    let req = e.worktree_request(false);
    let team = nexum_lib::teams::service::create(
        &e.svc,
        &e.db,
        e._dir.path(),
        |_| collector().0,
        team_request(&req),
    )
    .await
    .unwrap();
    let reviewer = team.agent(Role::Reviewer).unwrap();
    // What a failed first start leaves: the message stored, no CLI conversation.
    let lost = AgentEvent::UserMessage {
        text: "Review this".into(),
        attachments: vec![],
        from: None,
    };
    messages::append(&e.db, reviewer, "user", &lost).unwrap();
    let (sink, got) = collector();
    e.svc
        .send_from(reviewer, "Review this", None, sink)
        .await
        .unwrap();
    assert!(
        wait_for(&got, 10, turn_ended(1)).await,
        "{:?}",
        got.lock().unwrap()
    );
    let sent = std::fs::read_to_string(&e.stdin).unwrap();
    assert!(sent.contains(Role::Reviewer.brief()), "{sent}");
}

#[tokio::test]
async fn a_handover_sent_twice_at_once_goes_out_once() {
    use nexum_lib::teams::{self, HandOver, Role, service};
    let e = env(&["multi_turn.jsonl", "multi_turn.jsonl"]);
    let req = e.worktree_request(false);
    let team = service::create(
        &e.svc,
        &e.db,
        e._dir.path(),
        |_| collector().0,
        team_request(&req),
    )
    .await
    .unwrap();
    let (sink, _) = collector();
    let sinks = move |_id: uuid::Uuid| sink.clone();
    let h = HandOver {
        id: uuid::Uuid::now_v7(),
        from: Role::Builder,
        to: Role::Reviewer,
        text: "Done.".into(),
        with_diff: true,
        created_at: 0,
    };
    teams::put_handover(&e.db, team.id, &h).unwrap();
    let (a, b) = tokio::join!(
        service::send(&e.svc, &e.db, &sinks, h.id, None, None),
        service::send(&e.svc, &e.db, &sinks, h.id, None, None)
    );
    assert_eq!([a.is_ok(), b.is_ok()].iter().filter(|ok| **ok).count(), 1);
    assert_eq!(teams::list(&e.db, req.project_id).unwrap()[0].reviews, 1);
}

#[test]
fn team_set_auto_flips_auto() {
    use nexum_lib::teams::{self, Team};
    let e = env(&[]);
    let s = e.session();
    let id = uuid::Uuid::now_v7();
    teams::insert(
        &e.db,
        &Team {
            id,
            project_id: s.project_id,
            name: "t".into(),
            auto: false,
            max_rounds: 3,
            reviews: 0,
            created_at: 0,
            agents: vec![],
            handovers: vec![],
        },
    )
    .unwrap();
    assert!(teams::set_auto(&e.db, id, true).unwrap());
    assert!(teams::list(&e.db, s.project_id).unwrap()[0].auto);
    assert!(!teams::set_auto(&e.db, uuid::Uuid::now_v7(), true).unwrap());
}

#[test]
fn transcript_brief_keeps_newest() {
    let e = env(&[]);
    let s = e.session();
    for i in 1..=50 {
        let ev = AgentEvent::UserMessage {
            text: format!("m{i:02}{}", "x".repeat(997)),
            attachments: vec![],
            from: None,
        };
        messages::append(&e.db, s.id, "user", &ev).unwrap();
    }
    let b = nexum_lib::teams::transcript_brief(&e.db, s.id, 20_000).unwrap();
    assert!(b.starts_with("Conversation so far, from another chat:\n\n"));
    assert!(b.chars().count() <= 20_000);
    assert!(b.contains("User: m50") && !b.contains("m01"));
}

#[tokio::test]
async fn team_from_chat_briefs_planner() {
    use nexum_lib::teams::{Role, service};
    let e = env(&["multi_turn.jsonl"]);
    let req = e.worktree_request(false);
    let chat = e.session();
    let ev = AgentEvent::UserMessage {
        text: "Add voice input".into(),
        attachments: vec![],
        from: None,
    };
    messages::append(&e.db, chat.id, "user", &ev).unwrap();
    let mut new = team_request(&req);
    new.effort = Some("max".into());
    new.brief_from = Some(chat.id);
    let team = service::create(&e.svc, &e.db, e._dir.path(), |_| collector().0, new)
        .await
        .unwrap();
    for r in Role::ALL {
        let s = sessions::get(&e.db, team.agent(r).unwrap())
            .unwrap()
            .unwrap();
        assert_eq!(s.effort.as_deref(), Some("max"));
    }
    let planner = team.agent(Role::Planner).unwrap();
    let first = messages::list(&e.db, planner)
        .unwrap()
        .into_iter()
        .find_map(|m| match m.event {
            AgentEvent::UserMessage { text, .. } => Some(text),
            _ => None,
        })
        .unwrap();
    assert!(first.starts_with("Conversation so far"), "{first}");
}

/// A brief that can't be read (here: a stored event that no longer parses)
/// must not turn a made team into an error: the user would retry and get a
/// second team and worktree.
#[tokio::test]
async fn team_from_chat_with_unreadable_brief_still_returns_the_team() {
    use nexum_lib::teams::{self, service};
    let e = env(&[]);
    let req = e.worktree_request(false);
    let chat = e.session();
    let ev = AgentEvent::UserMessage {
        text: "Add voice input".into(),
        attachments: vec![],
        from: None,
    };
    messages::append(&e.db, chat.id, "user", &ev).unwrap();
    e.db.with(|c| {
        c.execute(
            "UPDATE messages SET payload_json = '{' WHERE session_id = ?1",
            [chat.id.to_string()],
        )
    })
    .unwrap();
    let mut new = team_request(&req);
    new.brief_from = Some(chat.id);
    let team = service::create(&e.svc, &e.db, e._dir.path(), |_| collector().0, new)
        .await
        .expect("the team was made, so create succeeds");
    let listed = teams::list(&e.db, req.project_id).unwrap();
    assert_eq!(
        listed.iter().map(|t| t.id).collect::<Vec<_>>(),
        vec![team.id]
    );
}

#[tokio::test]
async fn a_side_chat_starts_in_plan_mode_in_the_main_chats_folder() {
    let e = env(&[]);
    let main = e
        .svc
        .create(e.worktree_request(false), e._dir.path())
        .await
        .unwrap();
    let picked = accounts::create(&e.db, ClientKind::Claude, "Home", "#000", None).unwrap();
    let side = e
        .svc
        .create(
            NewSession {
                project_id: main.project_id,
                account_id: picked.id,
                client: ClientKind::Claude,
                title: "Where is X?".into(),
                model: None,
                worktree_path: None,
                branch: None,
                effort: None,
                permission_mode: None,
                // Asked for, but a side chat never gets a worktree of its own.
                use_worktree: true,
                parent_session_id: Some(main.id),
            },
            e._dir.path(),
        )
        .await
        .unwrap();
    assert_eq!(side.parent_session_id, Some(main.id));
    assert_eq!(side.account_id, picked.id);
    assert_eq!(side.permission_mode.as_deref(), Some("plan"));
    assert_eq!(
        e.svc.work_dir(&side).unwrap(),
        e.svc.work_dir(&main).unwrap()
    );
    assert_eq!(side.branch, main.branch);
    assert_eq!(e.worktree_entries(), 1);
}

#[tokio::test]
async fn a_side_chat_keeps_a_mode_picked_before_its_first_message() {
    let e = env(&[]);
    let main = e.session();
    let side = e
        .svc
        .create(
            NewSession {
                project_id: main.project_id,
                account_id: main.account_id,
                client: ClientKind::Claude,
                title: "q".into(),
                model: None,
                worktree_path: None,
                branch: None,
                effort: None,
                permission_mode: Some("acceptEdits".into()),
                use_worktree: false,
                parent_session_id: Some(main.id),
            },
            e._dir.path(),
        )
        .await
        .unwrap();
    assert_eq!(side.permission_mode.as_deref(), Some("acceptEdits"));
}

#[tokio::test]
async fn side_context_summarizes_the_main_chat_and_makes_no_session() {
    let e = env(&["commit_message.txt"]);
    let main = e.session();
    messages::append(
        &e.db,
        main.id,
        "user",
        &AgentEvent::UserMessage {
            text: "Fix the rail".into(),
            attachments: vec![],
            from: None,
        },
    )
    .unwrap();
    let text = e.svc.side_context(main.id, main.account_id).await.unwrap();
    assert!(
        text.starts_with("Context from the main chat:\n\nFix PATH lookup"),
        "{text}"
    );
    let stdin = std::fs::read_to_string(&e.stdin).unwrap();
    assert!(stdin.contains("User: Fix the rail"), "{stdin}");
    assert_eq!(sessions::list(&e.db, main.project_id).unwrap().len(), 1);
}

#[tokio::test]
async fn a_side_chat_of_a_team_agent_gets_no_handover() {
    use nexum_lib::teams::{self, Role, service};
    let e = env(&["multi_turn.jsonl"]);
    let req = e.worktree_request(false);
    let team = service::create(
        &e.svc,
        &e.db,
        e._dir.path(),
        |_| collector().0,
        team_request(&req),
    )
    .await
    .unwrap();
    let planner = team.agent(Role::Planner).unwrap();
    let side = e
        .svc
        .create(
            NewSession {
                use_worktree: false,
                parent_session_id: Some(planner),
                ..req.clone()
            },
            e._dir.path(),
        )
        .await
        .unwrap();
    messages::append(
        &e.db,
        side.id,
        "assistant",
        &AgentEvent::TextDelta {
            text: "An answer".into(),
        },
    )
    .unwrap();
    sessions::set_status(&e.db, side.id, sessions::SessionStatus::Idle).unwrap();
    let (sink, _) = collector();
    let sinks = move |_id: uuid::Uuid| sink.clone();
    assert!(
        !service::on_turn_end(&e.svc, &e.db, &sinks, side.id, false)
            .await
            .unwrap()
    );
    assert!(teams::of_session(&e.db, side.id).unwrap().is_none());
    assert!(
        teams::list(&e.db, req.project_id).unwrap()[0]
            .handovers
            .is_empty()
    );
}

#[tokio::test]
async fn fork_copies_the_transcript_and_resumes_with_fork_session() {
    let e = env(&["multi_turn.jsonl", "resume.jsonl"]);
    let s = e.session();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink.clone()).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await);
    e.svc.stop(s.id).await.unwrap();
    let fork = e.svc.fork(s.id).await.unwrap();
    assert_eq!(fork.title, "t (fork)");
    assert_eq!(fork.project_id, s.project_id);
    assert_eq!(kinds(&e.db, &fork), kinds(&e.db, &s));
    let (sink2, got2) = collector();
    e.svc.send(fork.id, "go on", sink2).await.unwrap();
    assert!(wait_for(&got2, 10, turn_ended(1)).await);
    let argv = std::fs::read_to_string(&e.argv).unwrap();
    let last = argv.lines().last().unwrap();
    assert!(
        last.contains("--resume a3f1a58a-747b-4804-a9f4-5fd38450585f"),
        "{argv}"
    );
    assert!(last.contains("--fork-session"), "{argv}");
    // Once it has its own conversation, the fork no longer starts from the source.
    assert_eq!(sessions::fork_from(&e.db, fork.id).unwrap(), None);
}

#[tokio::test]
async fn delete_removes_the_chat_and_its_messages() {
    let e = env(&["multi_turn.jsonl"]);
    let s = e.session();
    let (sink, got) = collector();
    e.svc.send(s.id, "hi", sink).await.unwrap();
    assert!(wait_for(&got, 10, turn_ended(1)).await);
    e.svc.delete(s.id, false).await.unwrap();
    assert!(sessions::get(&e.db, s.id).unwrap().is_none());
    assert!(messages::list(&e.db, s.id).unwrap().is_empty());
}
