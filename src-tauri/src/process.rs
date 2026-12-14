//! Child processes that must not outlive Nexum's interest in them: each one
//! runs as the head of its own process tree (a process group on macOS and
//! Linux, a Job Object on Windows), so stopping it also stops everything it
//! started: the real CLI behind an npm `.cmd` shim, MCP servers, git's ssh
//! and https helpers, hooks.

use process_wrap::tokio::*;
use std::process::{Output, Stdio};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// Why `output_within` failed.
#[derive(Debug, thiserror::Error)]
pub enum RunError {
    /// The program could not start (`NotFound` = not installed).
    #[error("failed to start: {0}")]
    Spawn(std::io::Error),
    /// It ran past the time limit; the whole tree was killed.
    #[error("took too long")]
    Timeout,
    #[error(transparent)]
    Io(std::io::Error),
}

/// Spawns `cmd` as the head of its own process tree. On Windows the console
/// window is hidden, since Nexum is a GUI app.
pub fn spawn_tree(cmd: tokio::process::Command) -> std::io::Result<Box<dyn ChildWrapper>> {
    let mut wrapped = CommandWrap::from(cmd);
    #[cfg(unix)]
    wrapped.wrap(ProcessGroup::leader());
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        wrapped.wrap(CreationFlags(CREATE_NO_WINDOW));
        wrapped.wrap(JobObject);
    }
    wrapped.wrap(KillOnDrop);
    wrapped.spawn()
}

/// Reads a pipe to its end (nothing when there is no pipe).
async fn read_all<R: tokio::io::AsyncRead + Unpin>(pipe: Option<R>) -> std::io::Result<Vec<u8>> {
    let mut buf = Vec::new();
    if let Some(mut p) = pipe {
        p.read_to_end(&mut buf).await?;
    }
    Ok(buf)
}

/// A spawned tree that is killed when dropped before it was waited for.
/// `KillOnDrop` alone ends only the head on macOS and Linux, so a cancelled
/// run (its future dropped: a one-shot the user stopped) would leave the real
/// CLI and its helpers running.
struct Tree {
    child: Box<dyn ChildWrapper>,
    waited: bool,
}

impl Drop for Tree {
    /// Kills the whole tree unless it already ended.
    fn drop(&mut self) {
        if !self.waited {
            let _ = self.child.start_kill();
        }
    }
}

/// Runs `cmd` to the end and collects its output, writing `stdin` to it when
/// given. The limit covers everything (writing stdin, waiting, reading the
/// output, which a helper the child left behind could hold open); past it the
/// whole tree is killed, and so it is when the returned future is dropped.
pub async fn output_within(
    mut cmd: tokio::process::Command,
    stdin: Option<String>,
    limit: Duration,
) -> Result<Output, RunError> {
    cmd.stdin(if stdin.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    let mut tree = Tree {
        child: spawn_tree(cmd).map_err(RunError::Spawn)?,
        waited: false,
    };
    let child = &mut tree.child;
    let pipe = child.stdin().take();
    let mut out = child.stdout().take();
    let mut err = child.stderr().take();
    let run = async {
        // Written alongside the reads, so a child that fills stdout first can't deadlock us.
        let write = async {
            if let (Some(mut p), Some(text)) = (pipe, stdin) {
                let _ = p.write_all(text.as_bytes()).await; // a child may exit without reading
            }
        };
        let ((), stdout, stderr) = tokio::join!(write, read_all(out.take()), read_all(err.take()));
        let status = child.wait().await?;
        Ok::<_, std::io::Error>(Output {
            status,
            stdout: stdout?,
            stderr: stderr?,
        })
    };
    let result = tokio::time::timeout(limit, run).await;
    let child = &mut tree.child;
    let result = match result {
        Ok(result) => result.map_err(RunError::Io),
        Err(_) => {
            let _ = child.start_kill();
            let _ = child.wait().await;
            Err(RunError::Timeout)
        }
    };
    // An I/O error may come before the wait: then the drop still kills the tree.
    tree.waited = !matches!(result, Err(RunError::Io(_)));
    result
}
