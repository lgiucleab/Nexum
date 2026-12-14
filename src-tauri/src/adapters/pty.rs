//! PTY service: runs a program (a shell, or a CLI in terminal mode) inside a
//! pseudo-terminal and streams its output. portable-pty uses ConPTY on
//! Windows and openpty on macOS/Linux, so the same code works on all three.
//! The service is independent of Tauri: output goes to a caller-provided sink,
//! which the Tauri layer turns into events and tests turn into channels.

use super::AdapterError;
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

/// Something a PTY produced.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PtyEvent {
    /// Raw bytes from the terminal (may split UTF-8 sequences; xterm.js handles that).
    Data(Vec<u8>),
    /// The program ended, with its exit code when known.
    Exit(Option<u32>),
}

/// Receives the events of one PTY. Called from a background thread.
pub type PtySink = Box<dyn Fn(PtyEvent) + Send + Sync>;

/// Owns every open PTY, keyed by id.
#[derive(Default)]
pub struct PtyService {
    // Shared with each PTY's waiter thread, which removes the entry on exit.
    ptys: Arc<Mutex<HashMap<String, PtyHandle>>>,
}

/// The parts of one PTY that later calls need. Dropping it closes the PTY.
struct PtyHandle {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    // Shared with the waiter thread. A cloned killer handle is not used
    // because killing through it fails on Windows ("The handle is invalid").
    child: SharedChild,
}

/// The child process, shared between the waiter thread and `kill`.
type SharedChild = Arc<Mutex<Box<dyn Child + Send + Sync>>>;

/// Turns any displayable error into an adapter error.
fn pty_err(e: impl std::fmt::Display) -> AdapterError {
    AdapterError::Spawn(format!("pty: {e}"))
}

impl PtyService {
    /// Starts `program` in a new PTY of `cols`×`rows` and returns its id.
    #[allow(clippy::too_many_arguments)]
    pub fn open(
        &self,
        program: &Path,
        args: &[OsString],
        cwd: &Path,
        env: &[(OsString, OsString)],
        cols: u16,
        rows: u16,
        sink: PtySink,
    ) -> Result<String, AdapterError> {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(pty_err)?;
        let mut cmd = CommandBuilder::new(program);
        cmd.args(args);
        cmd.cwd(cwd);
        for (k, v) in env {
            cmd.env(k, v);
        }
        let child: SharedChild =
            Arc::new(Mutex::new(pair.slave.spawn_command(cmd).map_err(pty_err)?));
        // On Unix, closing the last slave handle hangs up the terminal, and
        // macOS then discards output the reader has not read yet. So our copy
        // stays open until the child has exited and the reader had a moment
        // to drain; closing it then gives the reader its end-of-file.
        // Windows (ConPTY) does not need this.
        let slave = if cfg!(windows) {
            drop(pair.slave);
            None
        } else {
            Some(pair.slave)
        };
        let mut reader = pair.master.try_clone_reader().map_err(pty_err)?;
        let writer = pair.master.take_writer().map_err(pty_err)?;
        let id = uuid::Uuid::now_v7().to_string();
        self.ptys.lock().unwrap().insert(
            id.clone(),
            PtyHandle {
                master: pair.master,
                writer,
                child: child.clone(),
            },
        );

        // Waiter: learns the exit code. On Windows, ConPTY keeps the reader
        // open until the pseudo-console itself is closed, so after the child
        // exits we give the reader a moment to drain and then drop the handle.
        let (code_tx, code_rx) = mpsc::channel();
        let (ptys, waiter_id) = (self.ptys.clone(), id.clone());
        std::thread::spawn(move || {
            // Poll instead of a blocking wait so `kill` can lock the child meanwhile.
            let code = loop {
                match child.lock().unwrap().try_wait() {
                    Ok(Some(status)) => break Some(status.exit_code()),
                    Ok(None) => {}
                    Err(_) => break None,
                }
                std::thread::sleep(Duration::from_millis(50));
            };
            let _ = code_tx.send(code);
            if let Some(slave) = slave {
                std::thread::sleep(Duration::from_millis(100));
                drop(slave);
            }
            if cfg!(windows) {
                std::thread::sleep(Duration::from_millis(250));
                ptys.lock().unwrap().remove(&waiter_id);
            }
        });

        // Reader: forwards output until end-of-file, then reports the exit.
        let (ptys, reader_id) = (self.ptys.clone(), id.clone());
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => sink(PtyEvent::Data(buf[..n].to_vec())),
                }
            }
            let code = code_rx.recv_timeout(Duration::from_secs(5)).ok().flatten();
            ptys.lock().unwrap().remove(&reader_id);
            sink(PtyEvent::Exit(code));
        });
        Ok(id)
    }

    /// Runs `f` on the PTY `id`, or fails if it does not exist (any more).
    fn with<T>(
        &self,
        id: &str,
        f: impl FnOnce(&mut PtyHandle) -> Result<T, AdapterError>,
    ) -> Result<T, AdapterError> {
        let mut ptys = self.ptys.lock().unwrap();
        let handle = ptys
            .get_mut(id)
            .ok_or_else(|| AdapterError::Protocol(format!("no PTY {id}")))?;
        f(handle)
    }

    /// Sends keystrokes / bytes to the program.
    pub fn write(&self, id: &str, bytes: &[u8]) -> Result<(), AdapterError> {
        self.with(id, |h| {
            h.writer.write_all(bytes)?;
            h.writer.flush()?;
            Ok(())
        })
    }

    /// Changes the terminal size (the program gets SIGWINCH / a ConPTY resize).
    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), AdapterError> {
        self.with(id, |h| {
            h.master
                .resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(pty_err)
        })
    }

    /// Kills the program; the sink then receives `Exit`.
    pub fn kill(&self, id: &str) -> Result<(), AdapterError> {
        let handle = self
            .ptys
            .lock()
            .unwrap()
            .remove(id)
            .ok_or_else(|| AdapterError::Protocol(format!("no PTY {id}")))?;
        let mut child = handle.child.lock().unwrap();
        // The PTY's program leads its own session and process group (setsid),
        // so killing the group also ends what it started, even a child that
        // ignores the terminal's hang-up. On Windows, closing the pseudo
        // console (dropping `handle`) ends the processes attached to it.
        #[cfg(unix)]
        if let Some(pid) = child.process_id() {
            // shortcut: runs `kill` instead of adding a libc dependency for killpg.
            let _ = std::process::Command::new("kill")
                .args(["-KILL", "--", &format!("-{pid}")])
                .stderr(std::process::Stdio::null())
                .status();
        }
        match child.kill() {
            Ok(()) => Ok(()),
            // Already exited on its own: nothing left to kill.
            Err(_) if matches!(child.try_wait(), Ok(Some(_))) => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    /// Kills every open PTY. Called when the app quits.
    pub fn kill_all(&self) {
        let ids: Vec<String> = self.ptys.lock().unwrap().keys().cloned().collect();
        for id in ids {
            // Best effort: a PTY that exited meanwhile is already gone.
            let _ = self.kill(&id);
        }
    }
}

/// Arguments that make `shell` run one command line and exit: `/C` for
/// cmd.exe, `-Command` for PowerShell, `-c` for every POSIX-style shell.
pub fn shell_args(shell: &Path, command: &str) -> Vec<OsString> {
    // Split on both separators: a Windows path must parse on any host (tests).
    let text = shell.to_string_lossy().to_lowercase();
    let name = text.rsplit(['/', '\\']).next().unwrap_or("");
    let name = name.strip_suffix(".exe").unwrap_or(name);
    let flags: &[&str] = match name {
        "cmd" => &["/C"],
        "powershell" | "pwsh" => &["-NoLogo", "-Command"],
        _ => &["-c"],
    };
    flags
        .iter()
        .map(OsString::from)
        .chain([command.into()])
        .collect()
}

/// Arguments that make `shell` run a saved command. cmd.exe cannot take a
/// quoted command line safely (the PTY quotes `"` as `\"`, which cmd does not
/// understand), so for cmd the command is written to a `.cmd` file in
/// `script_dir` and that file is run instead.
pub fn command_args(
    shell: &Path,
    command: &str,
    script_dir: &Path,
) -> std::io::Result<Vec<OsString>> {
    let text = shell.to_string_lossy().to_lowercase();
    let name = text.rsplit(['/', '\\']).next().unwrap_or("");
    if name.strip_suffix(".exe").unwrap_or(name) != "cmd" {
        return Ok(shell_args(shell, command));
    }
    // shortcut: one file per run, left in the temp folder; clean up if it ever matters.
    let file = script_dir.join(format!("nexum-{}.cmd", uuid::Uuid::now_v7()));
    std::fs::write(&file, format!("@echo off\r\n{command}\r\n"))?;
    Ok(vec!["/C".into(), file.into_os_string()])
}

#[cfg(test)]
mod tests {

    #[test]
    fn cmd_runs_commands_from_a_script_file() {
        let dir = tempfile::tempdir().unwrap();
        let cmd = r#"npm run x -- --name "a b""#;
        let args =
            command_args(Path::new("C:\\Windows\\System32\\cmd.exe"), cmd, dir.path()).unwrap();
        assert_eq!(args[0], "/C");
        let script = std::fs::read_to_string(Path::new(&args[1])).unwrap();
        assert!(script.contains(cmd), "{script}");
        // Other shells take the line as one argument.
        let sh = command_args(Path::new("/bin/zsh"), cmd, dir.path()).unwrap();
        assert_eq!(sh, shell_args(Path::new("/bin/zsh"), cmd));
    }

    #[test]
    fn shell_args_per_shell() {
        let text = |shell: &str| -> Vec<String> {
            shell_args(std::path::Path::new(shell), "echo 'a b'")
                .iter()
                .map(|a| a.to_string_lossy().into_owned())
                .collect()
        };
        assert_eq!(text("/bin/zsh"), ["-c", "echo 'a b'"]);
        assert_eq!(text("C:\\Windows\\System32\\cmd.exe"), ["/C", "echo 'a b'"]);
        assert_eq!(text("pwsh.exe"), ["-NoLogo", "-Command", "echo 'a b'"]);
        assert_eq!(text("powershell"), ["-NoLogo", "-Command", "echo 'a b'"]);
    }
    use super::*;
    use std::path::PathBuf;
    use std::sync::mpsc;
    use std::time::Duration;

    /// Opens `program args` and returns the service, id and event receiver.
    fn open(program: &str, args: &[&str]) -> (PtyService, String, mpsc::Receiver<PtyEvent>) {
        let svc = PtyService::default();
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let id = svc
            .open(
                &PathBuf::from(program),
                &args.iter().map(OsString::from).collect::<Vec<_>>(),
                &std::env::temp_dir(),
                &[],
                80,
                24,
                Box::new(move |e| {
                    let _ = tx.lock().unwrap().send(e);
                }),
            )
            .unwrap();
        (svc, id, rx)
    }

    /// Collects output until `Exit` or the timeout; returns (text, exited).
    /// Like xterm.js does in the app, it answers the cursor-position query
    /// (`ESC[6n`) that Windows ConPTY sends before it releases any output.
    fn drain(
        svc: &PtyService,
        id: &str,
        rx: &mpsc::Receiver<PtyEvent>,
        timeout: Duration,
    ) -> (String, bool) {
        let deadline = std::time::Instant::now() + timeout;
        let mut out = Vec::new();
        while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
            match rx.recv_timeout(left) {
                Ok(PtyEvent::Data(d)) => {
                    if d.windows(4).any(|w| w == b"\x1b[6n") {
                        let _ = svc.write(id, b"\x1b[1;1R");
                    }
                    out.extend(d)
                }
                Ok(PtyEvent::Exit(_)) => return (String::from_utf8_lossy(&out).into(), true),
                Err(_) => break,
            }
        }
        (String::from_utf8_lossy(&out).into(), false)
    }

    /// A program that prints "hi" and exits, on each OS.
    fn echo_hi() -> (&'static str, Vec<&'static str>) {
        if cfg!(windows) {
            ("cmd.exe", vec!["/c", "echo hi"])
        } else {
            ("/bin/echo", vec!["hi"])
        }
    }

    /// A program that runs for ~30 s, on each OS.
    fn long_running() -> (&'static str, Vec<&'static str>) {
        if cfg!(windows) {
            ("cmd.exe", vec!["/c", "ping -n 30 127.0.0.1"])
        } else {
            ("/bin/sleep", vec!["30"])
        }
    }

    #[test]
    fn pty_echo_round_trip() {
        let (prog, args) = echo_hi();
        let (svc, id, rx) = open(prog, &args);
        let (text, exited) = drain(&svc, &id, &rx, Duration::from_secs(10));
        assert!(text.contains("hi"), "output was {text:?}");
        assert!(exited);
    }

    #[test]
    fn pty_resize_ok() {
        let (prog, args) = long_running();
        let (svc, id, _rx) = open(prog, &args);
        svc.resize(&id, 120, 40).unwrap();
        assert!(svc.resize("missing", 10, 10).is_err());
        svc.kill(&id).unwrap();
    }

    #[test]
    fn pty_write_reaches_program() {
        // `cat` (or `more` on Windows) echoes what it reads.
        let (prog, args): (&str, Vec<&str>) = if cfg!(windows) {
            ("cmd.exe", vec!["/q", "/k", "echo ready"])
        } else {
            ("/bin/cat", vec![])
        };
        let (svc, id, rx) = open(prog, &args);
        // Let the program start (and answer ConPTY's startup query) before typing.
        let (mut text, _) = drain(&svc, &id, &rx, Duration::from_millis(1500));
        let typed: &[u8] = if cfg!(windows) {
            b"echo typed\r\n"
        } else {
            b"typed\n"
        };
        svc.write(&id, typed).unwrap();
        text += &drain(&svc, &id, &rx, Duration::from_millis(1500)).0;
        svc.kill(&id).unwrap();
        assert!(text.contains("typed"), "output was {text:?}");
    }

    #[test]
    fn pty_kill_ends_process() {
        let (prog, args) = long_running();
        let (svc, id, rx) = open(prog, &args);
        let start = std::time::Instant::now();
        svc.kill(&id).unwrap();
        let (_, exited) = drain(&svc, &id, &rx, Duration::from_secs(3));
        assert!(exited, "no Exit event within 3 s");
        assert!(start.elapsed() < Duration::from_secs(3));
        assert!(
            svc.write(&id, b"x").is_err(),
            "killed PTY should be forgotten"
        );
    }

    /// Stop on a saved command ends everything it started, even a child that
    /// ignores the hang-up the terminal sends when the shell dies.
    #[cfg(unix)]
    #[test]
    fn pty_kill_ends_the_whole_tree() {
        let (svc, id, rx) = open(
            "/bin/sh",
            &["-c", "trap '' HUP; sleep 30 & echo pid=$!; wait"],
        );
        let mut text = String::new();
        let pid = loop {
            let (more, exited) = drain(&svc, &id, &rx, Duration::from_millis(200));
            text += &more;
            assert!(!exited, "ended early: {text:?}");
            if let Some(pid) = text
                .split("pid=")
                .nth(1)
                .and_then(|r| r.split_whitespace().next())
                .and_then(|p| p.parse::<u32>().ok())
            {
                break pid;
            }
        };
        svc.kill(&id).unwrap();
        let _ = drain(&svc, &id, &rx, Duration::from_secs(3));
        std::thread::sleep(Duration::from_millis(300));
        let alive = std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap()
            .success();
        assert!(!alive, "child {pid} survived the kill");
    }

    #[test]
    fn kill_all_ends_every_pty() {
        let (prog, args) = long_running();
        let (svc, id1, rx1) = open(prog, &args);
        let (tx2, rx2) = mpsc::channel();
        let tx2 = Mutex::new(tx2);
        let id2 = svc
            .open(
                &PathBuf::from(prog),
                &args.iter().map(OsString::from).collect::<Vec<_>>(),
                &std::env::temp_dir(),
                &[],
                80,
                24,
                Box::new(move |e| {
                    let _ = tx2.lock().unwrap().send(e);
                }),
            )
            .unwrap();
        svc.kill_all();
        assert!(
            drain(&svc, &id1, &rx1, Duration::from_secs(3)).1,
            "first PTY still running"
        );
        assert!(
            drain(&svc, &id2, &rx2, Duration::from_secs(3)).1,
            "second PTY still running"
        );
        assert!(svc.ptys.lock().unwrap().is_empty());
    }
}
