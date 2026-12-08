//! Review: one file's changes as chunks, and keeping (staging), unkeeping
//! or undoing a chunk or a whole file. Kept chunks are the index against
//! HEAD (`git diff --cached`); the others are the files against the index
//! (`git diff`). Each chunk carries its own patch, which `apply` hands back
//! to `git apply`; a patch that no longer fits fails there, untouched.

use super::{GIT, GitError, READ_TIMEOUT, WRITE_TIMEOUT, run, run_full};
use serde::{Deserialize, Serialize};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// The most text an untracked file may have to be shown (bigger files say so instead).
const MAX_NEW_FILE: u64 = 1_000_000;

/// One diff line: `kind` is ' ', '+' or '-'; line numbers in the old and new text.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Line {
    pub kind: char,
    pub old: Option<u32>,
    pub new: Option<u32>,
    pub text: String,
}

/// One chunk: its `@@` header, its lines, whether it is kept (staged), and
/// the patch (file header + this chunk) that keeps, unkeeps or undoes it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Hunk {
    pub header: String,
    pub lines: Vec<Line>,
    pub kept: bool,
    pub patch: String,
}

/// One file's changes, kept chunks first. `binary` files have no chunks.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FileDiff {
    pub path: String,
    pub binary: bool,
    pub untracked: bool,
    pub hunks: Vec<Hunk>,
}

/// What `apply` does with a chunk's patch.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    /// Stage it.
    Keep,
    /// Unstage a kept chunk.
    Unkeep,
    /// Revert it in the file.
    Undo,
}

/// Parses `git diff` output for one file into chunks (`kept` marks them all).
/// Returns whether git called the file binary.
pub fn parse(out: &str, kept: bool) -> (bool, Vec<Hunk>) {
    let mut header = String::new();
    let mut hunks: Vec<Hunk> = Vec::new();
    let mut binary = false;
    let (mut old, mut new) = (0u32, 0u32);
    for line in out.split_inclusive('\n') {
        let text = line.strip_suffix('\n').unwrap_or(line);
        if let Some(h) = text.strip_prefix("@@ ") {
            // "-a,b +c,d @@ context": the starts are what the counters need.
            let mut parts = h.split(' ');
            let start = |p: Option<&str>| -> u32 {
                p.and_then(|p| p[1..].split(',').next())
                    .and_then(|n| n.parse().ok())
                    .unwrap_or(0)
            };
            old = start(parts.next());
            new = start(parts.next());
            hunks.push(Hunk {
                header: text.to_string(),
                lines: vec![],
                kept,
                patch: header.clone() + line,
            });
            continue;
        }
        let Some(h) = hunks.last_mut() else {
            if text.starts_with("Binary files ") {
                binary = true;
            }
            header.push_str(line);
            continue;
        };
        h.patch.push_str(line);
        let (kind, rest) = text.split_at(text.len().min(1));
        let kind = kind.chars().next().unwrap_or(' ');
        let (o, n) = match kind {
            '+' => (None, Some(new)),
            '-' => (Some(old), None),
            ' ' => (Some(old), Some(new)),
            // "\ No newline at end of file": part of the patch, not a line.
            _ => continue,
        };
        old += o.is_some() as u32;
        new += n.is_some() as u32;
        h.lines.push(Line {
            kind,
            old: o,
            new: n,
            text: rest.to_string(),
        });
    }
    (binary, hunks)
}

/// The repository's top folder: patches and status paths are relative to it.
async fn top(dir: &Path) -> Result<PathBuf, GitError> {
    Ok(PathBuf::from(
        run(dir, &["rev-parse", "--show-toplevel"], READ_TIMEOUT)
            .await?
            .trim(),
    ))
}

/// A pathspec for exactly `path` (no globbing, from the top).
pub(super) fn spec(path: &str) -> String {
    format!(":(top,literal){path}")
}

/// The repository's top folder, after checking `path` stays inside it:
/// relative, with no `..` (the path comes from the frontend).
pub(super) async fn top_for(dir: &Path, path: &str) -> Result<PathBuf, GitError> {
    let inside = !path.is_empty()
        && Path::new(path)
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)));
    if !inside {
        return Err(GitError::Failed(format!(
            "not a path in the repository: {path}"
        )));
    }
    top(dir).await
}

/// `git diff` of one file with fixed prefixes, so patches apply whatever the user's config.
async fn diff(top: &Path, path: &str, cached: bool) -> Result<String, GitError> {
    let mut args = vec![
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        // Context lines are what lets `git apply` place a chunk; a user's
        // `diff.context=0` would make every patch fail.
        "-U3",
        "--no-renames",
    ];
    if cached {
        args.push("--cached");
    }
    let spec = spec(path);
    args.extend(["--", spec.as_str()]);
    run(top, &args, READ_TIMEOUT).await
}

/// One file's changes: kept chunks, then the rest. An untracked file is one
/// added chunk made from its text.
pub async fn file_diff(dir: &Path, path: &str) -> Result<FileDiff, GitError> {
    let top = top_for(dir, path).await?;
    let st = run(
        &top,
        &["status", "--porcelain", "-z", "--", &spec(path)],
        READ_TIMEOUT,
    )
    .await?;
    if st.starts_with("??") {
        return Ok(untracked(&top, path));
    }
    let (b1, mut hunks) = parse(&diff(&top, path, true).await?, true);
    let (b2, rest) = parse(&diff(&top, path, false).await?, false);
    hunks.extend(rest);
    Ok(FileDiff {
        path: path.into(),
        binary: b1 || b2,
        untracked: false,
        hunks,
    })
}

/// An untracked file as one all-added chunk; binary when it isn't small text.
fn untracked(top: &Path, path: &str) -> FileDiff {
    let file = top.join(path);
    // Never through a symlink (it could point at anything, credentials
    // included) and only regular files: a FIFO or device would block or never end.
    let meta = std::fs::symlink_metadata(&file)
        .ok()
        .filter(|m| m.is_file());
    let text = meta
        .as_ref()
        .filter(|m| m.len() <= MAX_NEW_FILE)
        .and_then(|_| {
            use std::io::Read;
            let mut b = Vec::new();
            std::fs::File::open(&file)
                .ok()?
                .take(MAX_NEW_FILE)
                .read_to_end(&mut b)
                .ok()?;
            Some(b)
        })
        .and_then(|b| String::from_utf8(b).ok())
        .filter(|t| !t.contains('\0'));
    let hunks = text
        .map(|t| {
            let lines = t
                .lines()
                .enumerate()
                .map(|(i, l)| Line {
                    kind: '+',
                    old: None,
                    new: Some(i as u32 + 1),
                    text: l.into(),
                })
                .collect::<Vec<_>>();
            // Kept or undone whole (`keep_file`, `undo_file`): no patch needed.
            Hunk {
                header: format!("@@ -0,0 +1,{} @@", lines.len()),
                lines,
                kept: false,
                patch: String::new(),
            }
        })
        .filter(|h| !h.lines.is_empty());
    FileDiff {
        path: path.into(),
        // No text to show for a file that has content: binary or too big.
        binary: hunks.is_none() && meta.is_none_or(|m| m.len() > 0),
        untracked: true,
        hunks: hunks.into_iter().collect(),
    }
}

/// Keeps, unkeeps or undoes one chunk with its patch.
pub async fn apply(dir: &Path, patch: &str, action: Action) -> Result<(), GitError> {
    if patch.is_empty() {
        return Err(GitError::Failed("nothing to apply".into()));
    }
    let top = top(dir).await?;
    let args: &[&str] = match action {
        Action::Keep => &["apply", "--cached", "-"],
        Action::Unkeep => &["apply", "--cached", "-R", "-"],
        Action::Undo => &["apply", "-R", "-"],
    };
    let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
    run_full(OsStr::new(GIT), &top, &args, WRITE_TIMEOUT, Some(patch))
        .await
        .map(|_| ())
}

/// Keeps a whole file (new files included).
pub async fn keep_file(dir: &Path, path: &str) -> Result<(), GitError> {
    let top = top_for(dir, path).await?;
    run(&top, &["add", "--", &spec(path)], WRITE_TIMEOUT)
        .await
        .map(|_| ())
}

/// Undoes a whole file: back to HEAD, kept chunks included; a file HEAD
/// doesn't have is unstaged and deleted.
pub async fn undo_file(dir: &Path, path: &str) -> Result<(), GitError> {
    let top = top_for(dir, path).await?;
    let spec = spec(path);
    let in_head = run(
        &top,
        &["cat-file", "-e", &format!("HEAD:{path}")],
        READ_TIMEOUT,
    )
    .await
    .is_ok();
    if in_head {
        return run(&top, &["checkout", "HEAD", "--", &spec], WRITE_TIMEOUT)
            .await
            .map(|_| ());
    }
    // `rm --cached` fails for a file never staged; that is fine.
    let _ = run(&top, &["rm", "-q", "--cached", "--", &spec], WRITE_TIMEOUT).await;
    std::fs::remove_file(top.join(path)).map_err(|e| GitError::Failed(e.to_string()))
}

/// Whether anything is kept (staged).
pub async fn has_kept(dir: &Path) -> Result<bool, GitError> {
    // `--quiet` answers through the exit code: 1 (with nothing on stderr)
    // means there are staged changes; anything else is a real failure.
    match run(dir, &["diff", "--cached", "--quiet"], READ_TIMEOUT).await {
        Ok(_) => Ok(false),
        Err(GitError::Failed(e)) if e.is_empty() => Ok(true),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::super::testing::*;
    use super::*;

    const TWO_HUNKS: &str = "diff --git a/f.txt b/f.txt\nindex 1..2 100644\n--- a/f.txt\n+++ b/f.txt\n@@ -1,2 +1,2 @@ fn top\n-a\n+A\n b\n@@ -9,2 +9,3 @@\n x\n y\n+z\n\\ No newline at end of file\n";

    #[test]
    fn parse_splits_chunks_with_line_numbers_and_patches() {
        let (binary, hunks) = parse(TWO_HUNKS, true);
        assert!(!binary);
        assert_eq!(hunks.len(), 2);
        assert!(hunks.iter().all(|h| h.kept));
        assert_eq!(hunks[0].header, "@@ -1,2 +1,2 @@ fn top");
        let first: Vec<_> = hunks[0]
            .lines
            .iter()
            .map(|l| (l.kind, l.old, l.new))
            .collect();
        assert_eq!(
            first,
            [
                ('-', Some(1), None),
                ('+', None, Some(1)),
                (' ', Some(2), Some(2))
            ]
        );
        assert_eq!(hunks[1].lines.last().unwrap().new, Some(11));
        // Each patch is the file header plus its own chunk only.
        assert!(hunks[1].patch.starts_with("diff --git a/f.txt b/f.txt\n"));
        assert!(hunks[1].patch.contains("@@ -9,2"));
        assert!(!hunks[1].patch.contains("@@ -1,2"));
        assert!(hunks[1].patch.ends_with("\\ No newline at end of file\n"));
    }

    #[test]
    fn parse_flags_binary_files() {
        let out = "diff --git a/i.png b/i.png\nindex 1..2 100644\nBinary files a/i.png and b/i.png differ\n";
        assert_eq!(parse(out, false), (true, vec![]));
    }

    /// A committed file of 30 numbered lines, then two far-apart edits.
    fn two_edits() -> tempfile::TempDir {
        let d = repo();
        let lines: Vec<String> = (1..=30).map(|i| i.to_string()).collect();
        std::fs::write(d.path().join("n.txt"), lines.join("\n") + "\n").unwrap();
        git(d.path(), &["add", "-A"]);
        git(d.path(), &["commit", "-q", "-m", "n"]);
        let mut edited = lines.clone();
        edited[0] = "one".into();
        edited[24] = "twenty-five".into();
        std::fs::write(d.path().join("n.txt"), edited.join("\n") + "\n").unwrap();
        d
    }

    #[tokio::test]
    async fn keeping_one_chunk_stages_only_that_chunk() {
        let d = two_edits();
        let f = file_diff(d.path(), "n.txt").await.unwrap();
        assert_eq!(f.hunks.len(), 2);
        assert!(f.hunks.iter().all(|h| !h.kept));
        apply(d.path(), &f.hunks[0].patch, Action::Keep)
            .await
            .unwrap();
        let f = file_diff(d.path(), "n.txt").await.unwrap();
        let kept: Vec<bool> = f.hunks.iter().map(|h| h.kept).collect();
        assert_eq!(kept, [true, false]);
        assert!(has_kept(d.path()).await.unwrap());
        // Unkeep puts it back.
        let kept_patch = f.hunks.iter().find(|h| h.kept).unwrap().patch.clone();
        apply(d.path(), &kept_patch, Action::Unkeep).await.unwrap();
        assert!(!has_kept(d.path()).await.unwrap());
    }

    #[tokio::test]
    async fn undo_reverts_one_chunk_in_the_file() {
        let d = two_edits();
        let f = file_diff(d.path(), "n.txt").await.unwrap();
        apply(d.path(), &f.hunks[1].patch, Action::Undo)
            .await
            .unwrap();
        // With `core.autocrlf=true` (Windows runners) git writes CRLF back, as a checkout would.
        let text = std::fs::read_to_string(d.path().join("n.txt"))
            .unwrap()
            .replace("\r\n", "\n");
        assert!(text.starts_with("one\n"));
        assert!(text.contains("\n25\n"));
    }

    #[tokio::test]
    async fn a_new_file_is_one_added_chunk_kept_or_deleted_whole() {
        let d = repo_with_commit();
        std::fs::write(d.path().join("new.rs"), "fn a() {}\nfn b() {}\n").unwrap();
        let f = file_diff(d.path(), "new.rs").await.unwrap();
        assert!(f.untracked);
        assert_eq!(f.hunks.len(), 1);
        let lines: Vec<_> = f.hunks[0].lines.iter().map(|l| (l.kind, l.new)).collect();
        assert_eq!(lines, [('+', Some(1)), ('+', Some(2))]);
        keep_file(d.path(), "new.rs").await.unwrap();
        let f = file_diff(d.path(), "new.rs").await.unwrap();
        assert!(!f.untracked && f.hunks.iter().all(|h| h.kept));
        undo_file(d.path(), "new.rs").await.unwrap();
        assert!(!d.path().join("new.rs").exists());
    }

    #[tokio::test]
    async fn undo_file_restores_the_committed_text() {
        let d = two_edits();
        let f = file_diff(d.path(), "n.txt").await.unwrap();
        apply(d.path(), &f.hunks[0].patch, Action::Keep)
            .await
            .unwrap();
        undo_file(d.path(), "n.txt").await.unwrap();
        assert!(file_diff(d.path(), "n.txt").await.unwrap().hunks.is_empty());
        assert!(!has_kept(d.path()).await.unwrap());
    }

    #[tokio::test]
    async fn a_stale_patch_fails_and_changes_nothing() {
        let d = two_edits();
        let f = file_diff(d.path(), "n.txt").await.unwrap();
        std::fs::write(d.path().join("n.txt"), "rewritten\n").unwrap();
        assert!(
            apply(d.path(), &f.hunks[0].patch, Action::Undo)
                .await
                .is_err()
        );
        assert_eq!(
            std::fs::read_to_string(d.path().join("n.txt")).unwrap(),
            "rewritten\n"
        );
    }

    #[tokio::test]
    async fn commit_takes_only_kept_chunks_when_some_are_kept() {
        let d = two_edits();
        let f = file_diff(d.path(), "n.txt").await.unwrap();
        apply(d.path(), &f.hunks[0].patch, Action::Keep)
            .await
            .unwrap();
        super::super::commit_all(d.path(), "kept").await.unwrap();
        // The unkept edit is still waiting in the file.
        let f = file_diff(d.path(), "n.txt").await.unwrap();
        assert_eq!(f.hunks.len(), 1);
        assert!(f.hunks[0].lines.iter().any(|l| l.text == "twenty-five"));
    }

    #[tokio::test]
    async fn keep_works_with_zero_context_config() {
        let d = two_edits();
        git(d.path(), &["config", "diff.context", "0"]);
        let f = file_diff(d.path(), "n.txt").await.unwrap();
        apply(d.path(), &f.hunks[0].patch, Action::Keep)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn paths_outside_the_repo_are_refused() {
        let d = repo_with_commit();
        for bad in ["../x", "/etc/hosts", "a/../../x"] {
            assert!(file_diff(d.path(), bad).await.is_err(), "{bad}");
            assert!(undo_file(d.path(), bad).await.is_err(), "{bad}");
            assert!(keep_file(d.path(), bad).await.is_err(), "{bad}");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_untracked_symlink_is_not_followed() {
        let d = repo_with_commit();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret"), "token").unwrap();
        std::os::unix::fs::symlink(outside.path().join("secret"), d.path().join("link")).unwrap();
        let f = file_diff(d.path(), "link").await.unwrap();
        assert!(
            f.hunks
                .iter()
                .all(|h| h.lines.iter().all(|l| l.text != "token"))
        );
    }

    #[tokio::test]
    async fn a_staged_rename_is_two_files() {
        let d = repo_with_commit();
        std::fs::write(d.path().join("old.txt"), "same\ntext\nhere\n").unwrap();
        git(d.path(), &["add", "-A"]);
        git(d.path(), &["commit", "-q", "-m", "o"]);
        git(d.path(), &["mv", "old.txt", "new.txt"]);
        let st = super::super::status(d.path()).await.unwrap().unwrap();
        let paths: Vec<&str> = st.files.iter().map(|f| f.path.as_str()).collect();
        assert!(
            paths.contains(&"old.txt") && paths.contains(&"new.txt"),
            "{paths:?}"
        );
        // Undoing both sides brings the old file back.
        undo_file(d.path(), "new.txt").await.unwrap();
        undo_file(d.path(), "old.txt").await.unwrap();
        assert!(d.path().join("old.txt").exists());
        assert!(!d.path().join("new.txt").exists());
    }

    #[tokio::test]
    async fn files_in_a_new_folder_are_listed_one_by_one() {
        let d = repo_with_commit();
        std::fs::create_dir(d.path().join("newdir")).unwrap();
        std::fs::write(d.path().join("newdir/a.txt"), "a\n").unwrap();
        let st = super::super::status(d.path()).await.unwrap().unwrap();
        assert!(st.files.iter().any(|f| f.path == "newdir/a.txt"));
    }

    #[tokio::test]
    async fn the_message_diff_covers_only_kept_changes_when_some_are_kept() {
        let d = two_edits();
        std::fs::write(d.path().join("other.txt"), "unkept\n").unwrap();
        let f = file_diff(d.path(), "n.txt").await.unwrap();
        apply(d.path(), &f.hunks[0].patch, Action::Keep)
            .await
            .unwrap();
        let text = super::super::diff_for_message(d.path()).await.unwrap();
        assert!(text.contains("+one"));
        assert!(!text.contains("twenty-five") && !text.contains("unkept"));
    }
}
