//! Tests for the background task registry: register, update, finish, stop,
//! dismiss, the hour after which finished entries go, and the change events.

use super::*;
use std::sync::{Arc, Mutex};

/// A registry that records every list it announces.
fn recorded() -> (Tasks, Arc<Mutex<Vec<Vec<Task>>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let tasks = Tasks::default();
    let s = seen.clone();
    tasks.set_listener(Box::new(move |list| s.lock().unwrap().push(list.to_vec())));
    (tasks, seen)
}

/// A one-shot for session `s`.
fn one_shot(kind: TaskKind) -> NewTask {
    NewTask {
        kind,
        session_id: Some(Uuid::nil()),
        project_id: Some(Uuid::nil()),
        account_id: None,
    }
}

#[test]
fn register_update_finish_and_events_in_order() {
    let (tasks, seen) = recorded();
    let id = tasks.register(one_shot(TaskKind::ContinueHere));
    tasks.update(id, "summarizing");
    tasks.finish(id, TaskState::Done, None);
    let seen = seen.lock().unwrap();
    let states: Vec<_> = seen
        .iter()
        .map(|l| (l[0].state, l[0].note.clone()))
        .collect();
    assert_eq!(
        states,
        [
            (TaskState::Running, None),
            (TaskState::Running, Some("summarizing".into())),
            (TaskState::Done, None),
        ]
    );
    assert!(seen[2][0].ended_at.is_some());
}

#[test]
fn a_second_limits_reading_replaces_the_accounts_last_one() {
    let tasks = Tasks::default();
    let account = Some(Uuid::now_v7());
    let limits = || NewTask {
        kind: TaskKind::Limits,
        session_id: None,
        project_id: None,
        account_id: account,
    };
    let first = tasks.register(limits());
    tasks.finish(first, TaskState::Done, Some("read".into()));
    let other = tasks.register(NewTask {
        account_id: Some(Uuid::now_v7()),
        ..limits()
    });
    let second = tasks.register(limits());
    let list = tasks.list();
    assert_eq!(list.len(), 2);
    assert!(list.iter().any(|t| t.id == other));
    assert!(
        list.iter()
            .any(|t| t.id == second && t.state == TaskState::Running)
    );
}

#[test]
fn finished_entries_go_after_an_hour() {
    let tasks = Tasks::default();
    let id = tasks.register(one_shot(TaskKind::CommitMessage));
    let running = tasks.register(one_shot(TaskKind::SideContext));
    tasks.finish(id, TaskState::Failed, Some("cli.failed".into()));
    let ended = tasks.list()[0].ended_at.unwrap();
    assert_eq!(tasks.list_at(ended + EXPIRY_MS - 1).len(), 2);
    let later = tasks.list_at(ended + EXPIRY_MS);
    // A running entry never expires.
    assert_eq!(later.iter().map(|t| t.id).collect::<Vec<_>>(), [running]);
}

#[test]
fn dismiss_removes_only_finished_entries() {
    let (tasks, seen) = recorded();
    let running = tasks.register(one_shot(TaskKind::HandOff));
    assert!(!tasks.dismiss(running));
    tasks.finish(running, TaskState::Done, None);
    assert!(tasks.dismiss(running));
    assert!(tasks.list().is_empty());
    assert!(seen.lock().unwrap().last().unwrap().is_empty());
}

#[tokio::test]
async fn run_records_the_outcome() {
    let tasks = Tasks::default();
    let ok: Result<Result<u8, String>, Stopped> = tasks
        .run(one_shot(TaskKind::ContinueHere), async { Ok(1) }, |_| None)
        .await;
    assert_eq!(ok, Ok(Ok(1)));
    let failed: Result<Result<u8, String>, Stopped> = tasks
        .run(
            one_shot(TaskKind::HandOff),
            async { Err("boom".to_string()) },
            |e: &String| Some(e.clone()),
        )
        .await;
    assert_eq!(failed, Ok(Err("boom".into())));
    let list = tasks.list();
    assert_eq!(
        list.iter()
            .map(|t| (t.state, t.note.clone()))
            .collect::<Vec<_>>(),
        [
            (TaskState::Done, None),
            (TaskState::Failed, Some("boom".into()))
        ]
    );
}

#[tokio::test]
async fn stop_cancels_a_running_one_shot() {
    let tasks = Arc::new(Tasks::default());
    // The future holds this; dropping it (the cancel) drops the sender.
    let (alive, mut dropped) = tokio::sync::oneshot::channel::<()>();
    let t = tasks.clone();
    let run = tokio::spawn(async move {
        t.run(
            one_shot(TaskKind::SideContext),
            async move {
                let _alive = alive;
                std::future::pending::<Result<(), String>>().await
            },
            |_| None,
        )
        .await
    });
    while tasks.list().is_empty() {
        tokio::task::yield_now().await;
    }
    let id = tasks.list()[0].id;
    assert!(tasks.stop(id));
    assert_eq!(run.await.unwrap(), Err(Stopped));
    // The work's future is gone, so whatever it ran was dropped with it.
    assert_eq!(
        dropped.try_recv(),
        Err(tokio::sync::oneshot::error::TryRecvError::Closed)
    );
    assert_eq!(tasks.list()[0].state, TaskState::Stopped);
    // Only a running one-shot can be stopped.
    assert!(!tasks.stop(id));
}

#[test]
fn a_limits_reading_has_no_stop() {
    let tasks = Tasks::default();
    let id = tasks.register(NewTask {
        kind: TaskKind::Limits,
        session_id: None,
        project_id: None,
        account_id: None,
    });
    assert!(!tasks.stop(id));
    assert_eq!(tasks.list()[0].state, TaskState::Running);
}
