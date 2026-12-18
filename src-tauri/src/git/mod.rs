//! Git through the user's `git` CLI (owner's decision: no libgit2). Every
//! call runs git directly with an argument list (no shell), never prompts,
//! and has a timeout, so a missing login or a dead remote fails instead of
//! hanging.

pub mod merge;
pub mod pr;
pub mod review;
pub mod status;
pub mod worktree;

use crate::process::{RunError, output_within};
use serde::Serialize;
pub use status::{ChangedFile, GitStatus};
use std::ffi::OsStr;
use std::path::Path;
use std::time::Duration;

/// How long a local read may take.
pub const READ_TIMEOUT: Duration = Duration::from_secs(10);
/// How long commands that write may take (hooks, signing, big checkouts):
/// killing them midway would leave `.git/index.lock` behind.
pub const WRITE_TIMEOUT: Duration = Duration::from_secs(120);
/// How long pull and push may take (network).
pub const NETWORK_TIMEOUT: Duration = Duration::from_secs(60);

/// Why a git call failed. `code()` is what the UI translates.
#[derive(Debug, thiserror::Error)]
pub enum GitError {
    #[error("git is not installed or not on PATH")]
    Missing,
    #[error("not a git repository")]
    NotRepo,
    /// git's own message (stderr, trimmed).
    #[error("{0}")]
    Failed(String),
    #[error("git took too long")]
    Timeout,
    #[error("nothing to commit")]
    NoChanges,
    #[error("the GitHub CLI (gh) is not installed or not on PATH")]
    GhMissing,
}

impl GitError {
    /// Stable code for the frontend's translated error text.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Missing => "git.missing",
            Self::NotRepo => "git.not_repo",
            Self::Failed(_) => "git.failed",
            Self::Timeout => "git.timeout",
            Self::NoChanges => "git.no_changes",
            Self::GhMissing => "gh.missing",
        }
    }
}

/// Lines added and removed against HEAD, and untracked files.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct DiffCounts {
    pub added: u32,
    pub removed: u32,
    pub untracked: u32,
}

/// The git executable, looked up on PATH.
const GIT: &str = "git";

/// `git <args>` in `dir`, set up never to ask for input.
pub fn command<I, S>(dir: &Path, args: I) -> tokio::process::Command
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    command_for(OsStr::new(GIT), dir, args)
}

/// `command` for any executable (tests pass one that does not exist).
fn command_for<I, S>(program: &OsStr, dir: &Path, args: I) -> tokio::process::Command
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .current_dir(dir)
        // A missing login fails with git's message instead of waiting on a prompt.
        .env("GIT_TERMINAL_PROMPT", "0")
        // The same for gh (Open PR).
        .env("GH_PROMPT_DISABLED", "1")
        // Reads must not take the index lock a running agent may need.
        .env("GIT_OPTIONAL_LOCKS", "0")
        // English, stable output for the parsers.
        .env("LC_ALL", "C")
        // A project folder's own .git/config must not get to run a program when
        // Nexum merely reads its status (the sidebar counts run on their own):
        // core.fsmonitor names a command git starts during `status`. Config set
        // through the environment outranks the repository's (git 2.31+), and
        // also reaches the git that gh runs.
        .env("GIT_CONFIG_COUNT", "1")
        .env("GIT_CONFIG_KEY_0", "core.fsmonitor")
        .env("GIT_CONFIG_VALUE_0", "false");
    cmd
}

/// Runs `program` (git) and returns stdout; `stdin` is written to it when given.
pub(super) async fn run_full(
    program: &OsStr,
    dir: &Path,
    args: &[&OsStr],
    timeout: Duration,
    stdin: Option<&str>,
) -> Result<String, GitError> {
    // Spawning in a missing folder also fails with NotFound: not "git is missing".
    if !dir.is_dir() {
        return Err(GitError::Failed(format!(
            "folder not found: {}",
            dir.display()
        )));
    }
    // As a process tree, so a timeout also stops git's ssh/https helpers and
    // hooks, which could otherwise keep holding locks.
    let cmd = command_for(program, dir, args);
    let out = output_within(cmd, stdin.map(str::to_string), timeout)
        .await
        .map_err(|e| match e {
            RunError::Spawn(e) if e.kind() == std::io::ErrorKind::NotFound => GitError::Missing,
            RunError::Spawn(e) | RunError::Io(e) => GitError::Failed(e.to_string()),
            RunError::Timeout => GitError::Timeout,
        })?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
    }
    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Err(if err.contains("not a git repository") {
        GitError::NotRepo
    } else {
        GitError::Failed(err)
    })
}

/// Runs `git <args>` in `dir`; stdout on success.
pub async fn run<S: AsRef<OsStr>>(
    dir: &Path,
    args: &[S],
    timeout: Duration,
) -> Result<String, GitError> {
    let args: Vec<&OsStr> = args.iter().map(AsRef::as_ref).collect();
    run_full(OsStr::new(GIT), dir, &args, timeout, None).await
}

/// Whether `dir` is inside a git working tree.
pub async fn is_repo(dir: &Path) -> Result<bool, GitError> {
    match run(dir, &["rev-parse", "--is-inside-work-tree"], READ_TIMEOUT).await {
        Ok(out) => Ok(out.trim() == "true"),
        Err(GitError::NotRepo) => Ok(false),
        Err(e) => Err(e),
    }
}

/// The most paths `files` returns; a bigger tree is cut there.
pub const MAX_FILES: usize = 20_000;

/// Tracked files plus new files that aren't ignored, relative to `dir`, with
/// `/` separators (git's own). None when `dir` is not a repository.
pub async fn files(dir: &Path) -> Result<Option<Vec<String>>, GitError> {
    // -z: names come raw, never quoted, so spaces and accents survive.
    let out = match run(
        dir,
        &["ls-files", "-co", "--exclude-standard", "-z"],
        READ_TIMEOUT,
    )
    .await
    {
        Ok(out) => out,
        Err(GitError::NotRepo) => return Ok(None),
        Err(e) => return Err(e),
    };
    Ok(Some(
        out.split('\0')
            .filter(|p| !p.is_empty())
            .take(MAX_FILES)
            .map(str::to_string)
            .collect(),
    ))
}

/// The most matches `grep` returns.
pub const MAX_MATCHES: usize = 500;

/// One line that matched a search, with its 1-based line number.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Match {
    pub path: String,
    pub line: u32,
    pub text: String,
}

/// Lines containing `query` (any case, as plain text) in tracked files and new
/// files that aren't ignored, binary files skipped. None when `dir` is not a
/// repository. `exclude` are pathspecs git must not search at all.
pub async fn grep(
    dir: &Path,
    query: &str,
    exclude: &[String],
) -> Result<Option<Vec<Match>>, GitError> {
    // shortcut: git still prints every match before the cut (20 per file);
    // stream and stop at MAX_MATCHES if huge repos make searches slow.
    let args = vec![
        "grep",
        "-n",
        "-I",
        "-i",
        "-F",
        "-z",
        "--untracked",
        "--max-count=20",
        "-e",
        query,
        "--",
    ];
    let args: Vec<&str> = args
        .into_iter()
        .chain(exclude.iter().map(String::as_str))
        .collect();
    let out = match run(dir, &args, READ_TIMEOUT).await {
        Ok(out) => out,
        Err(GitError::NotRepo) => return Ok(None),
        // git grep exits 1, silently, when nothing matches.
        Err(GitError::Failed(msg)) if msg.is_empty() => return Ok(Some(Vec::new())),
        Err(e) => return Err(e),
    };
    Ok(Some(
        out.lines()
            .filter_map(|l| {
                // -z: `path\0line\0text`, so paths with ':' parse right.
                let mut parts = l.splitn(3, '\0');
                let path = parts.next()?.to_string();
                let line = parts.next()?.parse().ok()?;
                let text = parts.next()?.trim().chars().take(200).collect();
                Some(Match { path, line, text })
            })
            .take(MAX_MATCHES)
            .collect(),
    ))
}

/// Makes `dir` a git repository.
pub async fn init(dir: &Path) -> Result<(), GitError> {
    run(dir, &["init", "-q"], READ_TIMEOUT).await.map(|_| ())
}

/// The folder's status; None when it is not a repository.
pub async fn status(dir: &Path) -> Result<Option<GitStatus>, GitError> {
    match run(
        dir,
        // Every file of a new folder, and a rename as its two paths, so each
        // row is one file Review can keep or undo.
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=all",
            "--no-renames",
        ],
        READ_TIMEOUT,
    )
    .await
    {
        Ok(out) => Ok(Some(GitStatus {
            merging: merge::merging(dir).await,
            ..status::parse(&out)
        })),
        Err(GitError::NotRepo) => Ok(None),
        Err(e) => Err(e),
    }
}

/// Adds up `git diff --numstat -z` output (binary files count 0).
fn add_numstat(out: &str, c: &mut DiffCounts) {
    let mut tokens = out.split('\0');
    while let Some(t) = tokens.next() {
        let mut f = t.splitn(3, '\t');
        let (Some(a), Some(r), Some(path)) = (f.next(), f.next(), f.next()) else {
            continue;
        };
        c.added += a.parse::<u32>().unwrap_or(0);
        c.removed += r.parse::<u32>().unwrap_or(0);
        if path.is_empty() {
            // A rename: the old and new paths follow as their own tokens.
            tokens.next();
            tokens.next();
        }
    }
}

/// Lines changed against HEAD plus untracked files; None for a non-repository.
/// With `base` (a worktree's base branch) the lines count from where HEAD left
/// it (`git merge-base`), so the branch's commits count and the base's later ones don't.
pub async fn diff_counts(dir: &Path, base: Option<&str>) -> Result<Option<DiffCounts>, GitError> {
    let Some(st) = status(dir).await? else {
        return Ok(None);
    };
    let mut c = DiffCounts {
        untracked: st.files.iter().filter(|f| f.code == '?').count() as u32,
        ..Default::default()
    };
    if st.has_commits {
        let from = match base {
            Some(b) => run(dir, &["merge-base", b, "HEAD"], READ_TIMEOUT)
                .await?
                .trim()
                .to_string(),
            None => "HEAD".into(),
        };
        add_numstat(
            &run(dir, &["diff", "--numstat", "-z", &from], READ_TIMEOUT).await?,
            &mut c,
        );
    } else {
        // No HEAD yet: staged files against nothing, then unstaged edits.
        add_numstat(
            &run(dir, &["diff", "--numstat", "-z", "--cached"], READ_TIMEOUT).await?,
            &mut c,
        );
        add_numstat(
            &run(dir, &["diff", "--numstat", "-z"], READ_TIMEOUT).await?,
            &mut c,
        );
    }
    Ok(Some(c))
}

/// The most diff text a commit message prompt gets.
const MAX_DIFF: usize = 60_000;

/// Every change as one text for the commit message prompt: the diff
/// against HEAD, then the untracked paths, cut to `MAX_DIFF` bytes.
/// Empty when there is nothing to commit.
pub async fn diff_for_message(dir: &Path) -> Result<String, GitError> {
    let st = status(dir).await?.ok_or(GitError::NotRepo)?;
    if st.files.is_empty() {
        return Ok(String::new());
    }
    // Once something is kept, the commit takes only that, so the message describes only that.
    if review::has_kept(dir).await? {
        return Ok(truncate(
            run(dir, &["diff", "--cached"], READ_TIMEOUT).await?,
        ));
    }
    let mut text = if st.has_commits {
        run(dir, &["diff", "HEAD"], READ_TIMEOUT).await?
    } else {
        run(dir, &["diff", "--cached"], READ_TIMEOUT).await?
            + &run(dir, &["diff"], READ_TIMEOUT).await?
    };
    let untracked: Vec<&str> = st
        .files
        .iter()
        .filter(|f| f.code == '?')
        .map(|f| f.path.as_str())
        .collect();
    if !untracked.is_empty() {
        text += &format!("\nUntracked files:\n{}\n", untracked.join("\n"));
    }
    Ok(truncate(text))
}

/// Cuts a diff to `MAX_DIFF` bytes on a character boundary, saying so.
fn truncate(mut text: String) -> String {
    if text.len() > MAX_DIFF {
        let mut cut = MAX_DIFF;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
        text += "\n[diff truncated]\n";
    }
    text
}

/// Commits the kept (staged) changes if there are any, else stages and
/// commits everything. The message goes through stdin so newlines and quotes
/// reach git untouched.
pub async fn commit_all(dir: &Path, message: &str) -> Result<(), GitError> {
    if !review::has_kept(dir).await? {
        run(dir, &["add", "-A"], WRITE_TIMEOUT).await?;
    }
    let args: Vec<&OsStr> = ["commit", "-q", "-F", "-"].iter().map(OsStr::new).collect();
    run_full(OsStr::new(GIT), dir, &args, WRITE_TIMEOUT, Some(message))
        .await
        .map(|_| ())
}

/// `git pull --ff-only`: never makes a merge commit on its own.
pub async fn pull(dir: &Path) -> Result<(), GitError> {
    run(dir, &["pull", "--ff-only"], NETWORK_TIMEOUT)
        .await
        .map(|_| ())
}

/// The push arguments: set the upstream on the first push.
pub fn push_args(upstream: Option<&str>) -> Vec<&'static str> {
    match upstream {
        Some(_) => vec!["push"],
        None => vec!["push", "-u", "origin", "HEAD"],
    }
}

/// Pushes the current branch.
pub async fn push(dir: &Path) -> Result<(), GitError> {
    let st = status(dir).await?.ok_or(GitError::NotRepo)?;
    run(dir, &push_args(st.upstream.as_deref()), NETWORK_TIMEOUT)
        .await
        .map(|_| ())
}

#[cfg(test)]
pub(crate) mod testing {
    //! Throwaway repositories for tests.
    use std::path::Path;
    use std::process::Command;

    /// Runs git in `dir` and panics on failure (test setup only).
    pub fn git(dir: &Path, args: &[&str]) {
        let ok = Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(
            ok.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&ok.stderr)
        );
    }

    /// A new repository on `main` with a local identity (never the global config).
    pub fn repo() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        git(d.path(), &["init", "-q", "-b", "main"]);
        git(d.path(), &["config", "user.name", "Nexum Test"]);
        git(d.path(), &["config", "user.email", "test@example.invalid"]);
        git(d.path(), &["config", "commit.gpgsign", "false"]);
        d
    }

    /// `repo()` with one committed file.
    pub fn repo_with_commit() -> tempfile::TempDir {
        let d = repo();
        std::fs::write(d.path().join("a.txt"), "a\nb\n").unwrap();
        git(d.path(), &["add", "-A"]);
        git(d.path(), &["commit", "-q", "-m", "first"]);
        d
    }
}

#[cfg(test)]
mod tests {
    use super::testing::*;
    use super::*;

    /// A folder's own `.git/config` must not get to run a command when Nexum
    /// reads its status on its own (the sidebar counts run for every project).
    #[cfg(unix)]
    #[tokio::test]
    async fn status_never_runs_the_repos_fsmonitor() {
        let d = repo_with_commit();
        let marker = d.path().join("fsmonitor-ran");
        git(
            d.path(),
            &[
                "config",
                "core.fsmonitor",
                &format!("touch '{}'", marker.display()),
            ],
        );
        status(d.path()).await.unwrap().unwrap();
        diff_counts(d.path(), None).await.unwrap();
        assert!(!marker.exists(), "the repository's fsmonitor command ran");
    }

    #[tokio::test]
    async fn status_handles_odd_names() {
        let d = repo_with_commit();
        for name in ["a b.txt", "é.md", "it's.rs"] {
            std::fs::write(d.path().join(name), "x").unwrap();
        }
        let s = status(d.path()).await.unwrap().unwrap();
        let mut paths: Vec<_> = s.files.iter().map(|f| f.path.clone()).collect();
        paths.sort();
        assert_eq!(paths, ["a b.txt", "it's.rs", "é.md"]);
        assert_eq!(s.branch.as_deref(), Some("main"));
    }

    #[tokio::test]
    async fn grep_finds_text_in_tracked_and_new_files_ignoring_case() {
        let d = repo_with_commit();
        std::fs::write(d.path().join(".gitignore"), "build/\n").unwrap();
        std::fs::create_dir_all(d.path().join("build")).unwrap();
        std::fs::write(d.path().join("build/out.js"), "Verify\n").unwrap();
        std::fs::write(d.path().join("new.ts"), "x\nconst ok = verify(a);\n").unwrap();
        std::fs::create_dir_all(d.path().join("secret")).unwrap();
        std::fs::write(d.path().join("secret/k.txt"), "verify\n").unwrap();
        let got = grep(d.path(), "VERIFY", &[":(exclude)secret".into()])
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            got,
            [Match {
                path: "new.ts".into(),
                line: 2,
                text: "const ok = verify(a);".into()
            }]
        );
        assert!(
            grep(d.path(), "nothing-like-this", &[])
                .await
                .unwrap()
                .unwrap()
                .is_empty()
        );
        let plain = tempfile::tempdir().unwrap();
        assert_eq!(grep(plain.path(), "x", &[]).await.unwrap(), None);
    }

    #[tokio::test]
    async fn files_lists_tracked_and_new_files_but_not_ignored_ones() {
        let d = repo_with_commit();
        std::fs::write(d.path().join(".gitignore"), "build/\n").unwrap();
        std::fs::create_dir_all(d.path().join("build")).unwrap();
        std::fs::write(d.path().join("build/out.js"), "x").unwrap();
        std::fs::create_dir_all(d.path().join("src")).unwrap();
        std::fs::write(d.path().join("src/a b.rs"), "x").unwrap();
        let mut got = files(d.path()).await.unwrap().unwrap();
        got.sort();
        assert_eq!(got, [".gitignore", "a.txt", "src/a b.rs"]);
        let plain = tempfile::tempdir().unwrap();
        assert_eq!(files(plain.path()).await.unwrap(), None);
    }

    #[tokio::test]
    async fn not_a_repo_is_none() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(status(d.path()).await.unwrap(), None);
        assert_eq!(diff_counts(d.path(), None).await.unwrap(), None);
        assert!(!is_repo(d.path()).await.unwrap());
    }

    #[tokio::test]
    async fn diff_for_message_is_truncated() {
        let d = repo_with_commit();
        std::fs::write(d.path().join("a.txt"), "x".repeat(70_000)).unwrap();
        std::fs::write(d.path().join("new.txt"), "n").unwrap();
        let text = diff_for_message(d.path()).await.unwrap();
        assert!(
            text.len() <= 60_000 + "\n[diff truncated]\n".len(),
            "{}",
            text.len()
        );
        assert!(text.trim_end().ends_with("[diff truncated]"));
        // Small changes are whole and list untracked files.
        std::fs::write(d.path().join("a.txt"), "a\n").unwrap();
        let text = diff_for_message(d.path()).await.unwrap();
        assert!(
            text.contains("-b") && text.contains("Untracked files:\nnew.txt"),
            "{text}"
        );
        // A clean tree gives nothing.
        commit_all(d.path(), "c").await.unwrap();
        assert_eq!(diff_for_message(d.path()).await.unwrap(), "");
    }

    #[tokio::test]
    async fn counts_tracked_and_untracked() {
        let d = repo_with_commit();
        std::fs::write(d.path().join("a.txt"), "a\nc\nd\n").unwrap();
        std::fs::write(d.path().join("new.txt"), "n\n").unwrap();
        let c = diff_counts(d.path(), None).await.unwrap().unwrap();
        assert_eq!(
            c,
            DiffCounts {
                added: 2,
                removed: 1,
                untracked: 1
            }
        );
        // A repository without commits counts against the empty tree.
        let u = repo();
        std::fs::write(u.path().join("x.txt"), "1\n").unwrap();
        git(u.path(), &["add", "x.txt"]);
        assert_eq!(diff_counts(u.path(), None).await.unwrap().unwrap().added, 1);
    }

    #[tokio::test]
    async fn counts_a_branch_against_where_it_left_its_base() {
        let d = repo_with_commit();
        git(d.path(), &["checkout", "-q", "-b", "work"]);
        // The same line rewritten twice before the commit counts once.
        std::fs::write(d.path().join("a.txt"), "a\nB1\n").unwrap();
        std::fs::write(d.path().join("a.txt"), "a\nB2\n").unwrap();
        git(d.path(), &["commit", "-q", "-am", "edit"]);
        // The base moves on: its new commit is not the branch's change.
        git(d.path(), &["checkout", "-q", "main"]);
        std::fs::write(d.path().join("z.txt"), "z\n").unwrap();
        git(d.path(), &["add", "z.txt"]);
        git(d.path(), &["commit", "-q", "-m", "base moves"]);
        git(d.path(), &["checkout", "-q", "work"]);
        // Uncommitted and untracked work count too.
        std::fs::write(d.path().join("a.txt"), "a\nB2\nc\n").unwrap();
        std::fs::write(d.path().join("new.txt"), "n\n").unwrap();
        let c = diff_counts(d.path(), Some("main")).await.unwrap().unwrap();
        assert_eq!(
            c,
            DiffCounts {
                added: 2,
                removed: 1,
                untracked: 1
            }
        );
    }

    #[tokio::test]
    async fn commit_all_includes_untracked() {
        let d = repo_with_commit();
        std::fs::write(d.path().join("new.txt"), "n\n").unwrap();
        commit_all(d.path(), "feat: add \"new\"\n\nBody line")
            .await
            .unwrap();
        assert!(status(d.path()).await.unwrap().unwrap().files.is_empty());
        let log = run(d.path(), &["log", "-1", "--format=%B"], READ_TIMEOUT)
            .await
            .unwrap();
        assert_eq!(log.trim(), "feat: add \"new\"\n\nBody line");
    }

    #[test]
    fn push_without_upstream_sets_it() {
        assert_eq!(push_args(None), ["push", "-u", "origin", "HEAD"]);
        assert_eq!(push_args(Some("origin/main")), ["push"]);
    }

    #[test]
    fn git_never_prompts() {
        let cmd = command(Path::new("."), ["status"]);
        let prompt = cmd
            .as_std()
            .get_envs()
            .find(|(k, _)| *k == "GIT_TERMINAL_PROMPT");
        assert_eq!(prompt.and_then(|(_, v)| v), Some(std::ffi::OsStr::new("0")));
    }

    #[tokio::test]
    async fn missing_folder_is_not_missing_git() {
        let d = tempfile::tempdir().unwrap();
        let gone = d.path().join("gone");
        let err = status(&gone).await.unwrap_err();
        assert!(matches!(err, GitError::Failed(_)), "{err:?}");
    }

    #[tokio::test]
    async fn missing_git_is_reported() {
        // A name no PATH holds: spawning fails with NotFound, as with git absent.
        // (Hiding git by emptying PATH doesn't work on Windows, which also
        // searches system folders.)
        let program = OsStr::new("nexum-test-no-such-git");
        let args = [OsStr::new("status")];
        let err = run_full(program, Path::new("."), &args, READ_TIMEOUT, None)
            .await
            .unwrap_err();
        assert!(matches!(err, GitError::Missing), "{err:?}");
    }
}
