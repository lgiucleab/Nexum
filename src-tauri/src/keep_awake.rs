//! "Keep awake for this chat": while any chat marked keep-awake is running,
//! Nexum holds the OS's "don't idle-sleep" request; it lets go when none is.
//! No extra crate: macOS runs `caffeinate`, Linux `systemd-inhibit` when it
//! is installed. Both helpers end on their own if Nexum dies.

use crate::commands::AppState;
use crate::process::spawn_tree;
use process_wrap::tokio::ChildWrapper;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// How often the running chats are checked.
const INTERVAL: Duration = Duration::from_secs(5);

/// The helper process holding the request, if any.
static HELD: Mutex<Option<Box<dyn ChildWrapper>>> = Mutex::new(None);

/// Starts the background check that holds or releases the request.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let want = match &app.state::<AppState>().0 {
                Ok(r) => crate::sessions::any_awake_running(&r.db).unwrap_or(false),
                Err(_) => false,
            };
            hold(want);
            tokio::time::sleep(INTERVAL).await;
        }
    });
}

/// Holds (`true`) or releases (`false`) the request. Must run inside the
/// async runtime (the helper is a tokio child).
pub fn hold(on: bool) {
    let mut held = HELD.lock().unwrap();
    if on == held.is_some() {
        return;
    }
    match held.take() {
        // Kills the helper's whole process group.
        Some(mut child) => {
            let _ = child.start_kill();
        }
        // A helper that can't start (not installed) is skipped silently.
        None => *held = inhibitor().and_then(|cmd| spawn_tree(cmd).ok()),
    }
}

/// Releases the request (app exit).
pub fn release() {
    if let Some(mut child) = HELD.lock().unwrap().take() {
        let _ = child.start_kill();
    }
}

/// The command that keeps the computer awake until killed or Nexum exits.
#[cfg(target_os = "macos")]
fn inhibitor() -> Option<tokio::process::Command> {
    // -i: no idle sleep; -w: until this process (Nexum) exits.
    let mut cmd = tokio::process::Command::new("caffeinate");
    cmd.arg("-i").arg("-w").arg(std::process::id().to_string());
    Some(cmd)
}

/// The command that keeps the computer awake until killed or Nexum exits.
#[cfg(target_os = "linux")]
fn inhibitor() -> Option<tokio::process::Command> {
    let inhibit = which::which("systemd-inhibit").ok()?;
    let mut cmd = tokio::process::Command::new(inhibit);
    // `tail --pid` instead of `sleep infinity`: it ends with Nexum, so a
    // crash can't leave the lock held.
    cmd.args([
        "--what=idle:sleep",
        "--why=A Nexum chat is running",
        "tail",
        "-f",
        "/dev/null",
    ])
    .arg(format!("--pid={}", std::process::id()));
    Some(cmd)
}

/// The command that keeps the computer awake until killed or Nexum exits.
// shortcut: no-op on Windows (and other systems); SetThreadExecutionState
// needs the `windows-sys` crate, which Nexum does not depend on yet. Add it
// when Windows users ask for keep-awake.
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn inhibitor() -> Option<tokio::process::Command> {
    None
}
