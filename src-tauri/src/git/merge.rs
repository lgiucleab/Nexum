//! Merging: a worktree's branch into the project folder, a pull that can't
//! fast-forward, and resolving the conflicts either leaves. Conflicts are
//! read from the markers git writes in the file (diff3 style when Nexum
//! started the merge, so the common base is there too) and resolved by
//! rewriting the file; a file with no markers left is staged.

use super::review::{spec, top_for};
use super::{GitError, NETWORK_TIMEOUT, READ_TIMEOUT, WRITE_TIMEOUT, run};
use serde::{Deserialize, Serialize};
use std::path::Path;

/// Merges started here write the common base into the markers.
const DIFF3: &str = "merge.conflictStyle=diff3";
/// The biggest file read for conflicts (bigger ones resolve whole).
const MAX_FILE: u64 = 2_000_000;

/// One part of a conflicted file: plain lines, or a conflict with both sides
/// and the base when the markers have it. Lines come without their endings.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Segment {
    Text {
        lines: Vec<String>,
    },
    Conflict {
        ours: Vec<String>,
        base: Option<Vec<String>>,
        theirs: Vec<String>,
    },
}

/// A conflicted file: its parts, or none when it has no readable markers
/// (binary, too big, deleted on one side), which then resolves whole.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ConflictFile {
    pub path: String,
    pub segments: Vec<Segment>,
}

/// Which side a conflict, or a whole file, takes.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Side {
    Ours,
    Theirs,
    Both,
}

/// A parsed part, borrowing the file's lines with their endings, so a
/// rewrite keeps the file's own (CRLF stays CRLF).
enum Part<'a> {
    Text(&'a str),
    Conflict {
        ours: Vec<&'a str>,
        base: Option<Vec<&'a str>>,
        theirs: Vec<&'a str>,
        /// Every line from `<<<<<<<` to `>>>>>>>`, to write back untouched.
        raw: Vec<&'a str>,
    },
}

/// Whether `line` is the marker `mark` (seven characters, then the end or a space).
fn is_marker(line: &str, mark: &str) -> bool {
    let l = line.trim_end_matches(['\r', '\n']);
    l == mark || l.strip_prefix(mark).is_some_and(|r| r.starts_with(' '))
}

/// Splits `text` into plain lines and conflicts; None when markers are
/// ambiguous (a second separator, a marker inside a side), so the file is
/// only resolved whole rather than rewritten wrong. An unclosed `<<<<<<<`
/// stays plain text.
fn parse(text: &str) -> Option<Vec<Part<'_>>> {
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    let mut parts = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let close = is_marker(lines[i], "<<<<<<<")
            .then(|| (i + 1..lines.len()).find(|&j| is_marker(lines[j], ">>>>>>>")))
            .flatten();
        let Some(close) = close else {
            parts.push(Part::Text(lines[i]));
            i += 1;
            continue;
        };
        let body = &lines[i + 1..close];
        let base_at = body.iter().position(|l| is_marker(l, "|||||||"));
        // With a base (diff3, how Nexum merges) the separator comes after it,
        // so a "=======" heading underline on our side isn't taken for it.
        let from = base_at.map_or(0, |b| b + 1);
        let seps: Vec<usize> = (from..body.len())
            .filter(|&k| is_marker(body[k], "======="))
            .collect();
        let [sep] = seps[..] else { return None };
        let (ours, base) = match base_at {
            Some(b) => (&body[..b], Some(&body[b + 1..sep])),
            None => (&body[..sep], None),
        };
        let theirs = &body[sep + 1..];
        let marked = |ls: &[&str]| {
            ls.iter().any(|l| {
                ["<<<<<<<", "|||||||", ">>>>>>>"]
                    .iter()
                    .any(|m| is_marker(l, m))
            })
        };
        if marked(ours) || base.is_some_and(marked) || marked(theirs) {
            return None;
        }
        parts.push(Part::Conflict {
            ours: ours.to_vec(),
            base: base.map(<[&str]>::to_vec),
            theirs: theirs.to_vec(),
            raw: lines[i..=close].to_vec(),
        });
        i = close + 1;
    }
    Some(parts)
}

/// Lines without their endings, for display.
fn bare(lines: &[&str]) -> Vec<String> {
    lines
        .iter()
        .map(|l| l.trim_end_matches(['\r', '\n']).to_string())
        .collect()
}

/// The parts as the frontend shows them: plain runs joined, conflicts apart.
fn segments(parts: &[Part]) -> Vec<Segment> {
    let mut out: Vec<Segment> = Vec::new();
    for p in parts {
        match p {
            Part::Text(l) => match out.last_mut() {
                Some(Segment::Text { lines }) => lines.extend(bare(&[l])),
                _ => out.push(Segment::Text { lines: bare(&[l]) }),
            },
            Part::Conflict {
                ours, base, theirs, ..
            } => out.push(Segment::Conflict {
                ours: bare(ours),
                base: base.as_deref().map(bare),
                theirs: bare(theirs),
            }),
        }
    }
    out
}

/// The file's text when it is a small regular file (never through a symlink).
fn read_text(file: &Path) -> Option<String> {
    let meta = std::fs::symlink_metadata(file).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return None;
    }
    String::from_utf8(std::fs::read(file).ok()?).ok()
}

/// The name of what is being merged in, when a merge is in progress.
pub async fn merging(dir: &Path) -> Option<String> {
    run(
        dir,
        &["rev-parse", "-q", "--verify", "MERGE_HEAD"],
        READ_TIMEOUT,
    )
    .await
    .ok()?;
    let name = run(
        dir,
        &[
            "name-rev",
            "--name-only",
            "--exclude=refs/tags/*",
            "MERGE_HEAD",
        ],
        READ_TIMEOUT,
    )
    .await
    .unwrap_or_default();
    let name = name.trim();
    let name = name.strip_prefix("remotes/").unwrap_or(name);
    Some(if name.is_empty() || name == "undefined" {
        "MERGE_HEAD".into()
    } else {
        name.into()
    })
}

/// Turns the result of a merging command into "stopped on conflicts" (true)
/// or done (false): a conflict leaves MERGE_HEAD behind and is not an error.
async fn outcome(dir: &Path, result: Result<String, GitError>) -> Result<bool, GitError> {
    match result {
        Ok(_) => Ok(false),
        Err(_) if merging(dir).await.is_some() => Ok(true),
        Err(e) => Err(e),
    }
}

/// Merges `branch` into the branch checked out in `dir` with a merge commit.
pub async fn merge(dir: &Path, branch: &str) -> Result<bool, GitError> {
    not_merging(dir).await?;
    let r = run(
        dir,
        &["-c", DIFF3, "merge", "--no-ff", "--no-edit", branch],
        WRITE_TIMEOUT,
    )
    .await;
    outcome(dir, r).await
}

/// Pulls and merges when a fast-forward isn't possible.
pub async fn pull_merge(dir: &Path) -> Result<bool, GitError> {
    not_merging(dir).await?;
    let r = run(
        dir,
        &["-c", DIFF3, "pull", "--no-rebase", "--no-edit"],
        NETWORK_TIMEOUT,
    )
    .await;
    outcome(dir, r).await
}

/// Cancels the merge in progress, back to before it started.
pub async fn abort(dir: &Path) -> Result<(), GitError> {
    run(dir, &["merge", "--abort"], WRITE_TIMEOUT)
        .await
        .map(|_| ())
}

/// Commits the merge once every conflict is resolved.
pub async fn finish(dir: &Path) -> Result<(), GitError> {
    run(dir, &["commit", "-q", "--no-edit"], WRITE_TIMEOUT)
        .await
        .map(|_| ())
}

/// One conflicted file's parts.
pub async fn conflict_file(dir: &Path, path: &str) -> Result<ConflictFile, GitError> {
    let top = top_for(dir, path).await?;
    let segments = read_text(&top.join(path))
        .and_then(|t| parse(&t).map(|p| segments(&p)))
        .filter(|s| s.iter().any(|x| matches!(x, Segment::Conflict { .. })))
        .unwrap_or_default();
    Ok(ConflictFile {
        path: path.into(),
        segments,
    })
}

/// Both sides of a conflict as the screen showed them.
pub type Seen = (Vec<String>, Vec<String>);

/// Resolves conflict number `index` of the file with `side`, then stages
/// the file when no conflict is left. With `seen`, the conflict must still
/// have those sides: the file is read again, and an agent or editor may
/// have resolved an earlier one meanwhile, shifting the numbers.
pub async fn resolve(
    dir: &Path,
    path: &str,
    index: usize,
    seen: Option<Seen>,
    side: Side,
) -> Result<(), GitError> {
    let top = top_for(dir, path).await?;
    let file = top.join(path);
    let text = read_text(&file).ok_or_else(|| GitError::Failed("can't read the file".into()))?;
    let parts = parse(&text)
        .ok_or_else(|| GitError::Failed("the conflict markers can't be read".into()))?;
    let mut n = 0;
    let mut out = String::with_capacity(text.len());
    let mut left = 0;
    for p in &parts {
        match p {
            Part::Text(l) => out.push_str(l),
            Part::Conflict { ours, theirs, .. } if n == index => {
                n += 1;
                if seen
                    .as_ref()
                    .is_some_and(|(o, t)| *o != bare(ours) || *t != bare(theirs))
                {
                    return Err(GitError::Failed("that conflict changed; reload".into()));
                }
                let chosen: Vec<&str> = match side {
                    Side::Ours => ours.clone(),
                    Side::Theirs => theirs.clone(),
                    Side::Both => ours.iter().chain(theirs).copied().collect(),
                };
                chosen.iter().for_each(|l| out.push_str(l));
            }
            Part::Conflict { raw, .. } => {
                n += 1;
                left += 1;
                raw.iter().for_each(|l| out.push_str(l));
            }
        }
    }
    if index >= n {
        return Err(GitError::Failed("that conflict is gone; reload".into()));
    }
    std::fs::write(&file, out).map_err(|e| GitError::Failed(e.to_string()))?;
    if left == 0 {
        run(&top, &["add", "--", &spec(path)], WRITE_TIMEOUT).await?;
    }
    Ok(())
}

/// Resolves a whole file with one side (for files without markers); a side
/// that deleted the file deletes it.
pub async fn resolve_file(dir: &Path, path: &str, side: Side) -> Result<(), GitError> {
    let top = top_for(dir, path).await?;
    let spec = spec(path);
    let flag = if side == Side::Theirs {
        "--theirs"
    } else {
        "--ours"
    };
    if run(&top, &["checkout", flag, "--", &spec], WRITE_TIMEOUT)
        .await
        .is_ok()
    {
        run(&top, &["add", "--", &spec], WRITE_TIMEOUT).await?;
    } else {
        run(&top, &["rm", "-q", "--", &spec], WRITE_TIMEOUT).await?;
    }
    Ok(())
}

/// Marks a file resolved as it is now (fixed by hand or by a chat).
pub async fn mark_resolved(dir: &Path, path: &str) -> Result<(), GitError> {
    let top = top_for(dir, path).await?;
    run(&top, &["add", "--", &spec(path)], WRITE_TIMEOUT)
        .await
        .map(|_| ())
}

/// Fails when a merge is already in progress: git would fail too, and its
/// leftover MERGE_HEAD would read as new conflicts.
async fn not_merging(dir: &Path) -> Result<(), GitError> {
    match merging(dir).await {
        Some(m) => Err(GitError::Failed(format!(
            "a merge of {m} is already in progress"
        ))),
        None => Ok(()),
    }
}

/// Brings the file's conflicts back, undoing its resolutions.
pub async fn restart(dir: &Path, path: &str) -> Result<(), GitError> {
    let top = top_for(dir, path).await?;
    run(
        &top,
        &["-c", DIFF3, "checkout", "-m", "--", &spec(path)],
        WRITE_TIMEOUT,
    )
    .await
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::super::testing::*;
    use super::*;

    /// `main` and `feature` both change line 2 of a.txt; feature also adds b.txt.
    fn diverged() -> tempfile::TempDir {
        let d = repo_with_commit();
        git(d.path(), &["checkout", "-q", "-b", "feature"]);
        std::fs::write(d.path().join("a.txt"), "a\nfeature\n").unwrap();
        std::fs::write(d.path().join("b.txt"), "b\n").unwrap();
        git(d.path(), &["add", "-A"]);
        git(d.path(), &["commit", "-q", "-m", "feature"]);
        git(d.path(), &["checkout", "-q", "main"]);
        std::fs::write(d.path().join("a.txt"), "a\nmain\n").unwrap();
        git(d.path(), &["commit", "-q", "-am", "main"]);
        d
    }

    #[test]
    fn parse_reads_two_way_and_diff3_conflicts() {
        let text = "top\n<<<<<<< HEAD\nours\n||||||| base\nold\n=======\ntheirs\n>>>>>>> feature\nmid\n<<<<<<< HEAD\no2\n=======\nt2\n>>>>>>> feature\n";
        let s = segments(&parse(text).unwrap());
        assert_eq!(
            s,
            [
                Segment::Text {
                    lines: vec!["top".into()]
                },
                Segment::Conflict {
                    ours: vec!["ours".into()],
                    base: Some(vec!["old".into()]),
                    theirs: vec!["theirs".into()]
                },
                Segment::Text {
                    lines: vec!["mid".into()]
                },
                Segment::Conflict {
                    ours: vec!["o2".into()],
                    base: None,
                    theirs: vec!["t2".into()]
                },
            ]
        );
    }

    #[test]
    fn an_unfinished_conflict_stays_plain_text() {
        let s = segments(&parse("<<<<<<< HEAD\nx\n").unwrap());
        assert_eq!(
            s,
            [Segment::Text {
                lines: vec!["<<<<<<< HEAD".into(), "x".into()]
            }]
        );
    }

    #[tokio::test]
    async fn a_clean_merge_makes_a_merge_commit() {
        let d = repo_with_commit();
        git(d.path(), &["checkout", "-q", "-b", "feature"]);
        std::fs::write(d.path().join("b.txt"), "b\n").unwrap();
        git(d.path(), &["add", "-A"]);
        git(d.path(), &["commit", "-q", "-m", "b"]);
        git(d.path(), &["checkout", "-q", "main"]);
        assert!(!merge(d.path(), "feature").await.unwrap());
        assert!(d.path().join("b.txt").exists());
        assert_eq!(merging(d.path()).await, None);
    }

    #[tokio::test]
    async fn conflicts_stop_the_merge_and_show_the_base() {
        let d = diverged();
        assert!(merge(d.path(), "feature").await.unwrap());
        assert_eq!(merging(d.path()).await.as_deref(), Some("feature"));
        let st = super::super::status(d.path()).await.unwrap().unwrap();
        assert!(st.files.iter().any(|f| f.path == "a.txt" && f.code == 'U'));
        let f = conflict_file(d.path(), "a.txt").await.unwrap();
        assert!(f.segments.contains(&Segment::Conflict {
            ours: vec!["main".into()],
            base: Some(vec!["b".into()]),
            theirs: vec!["feature".into()]
        }));
    }

    #[tokio::test]
    async fn resolving_the_last_conflict_stages_the_file_and_finish_commits() {
        let d = diverged();
        merge(d.path(), "feature").await.unwrap();
        resolve(d.path(), "a.txt", 0, None, Side::Both)
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(d.path().join("a.txt"))
                .unwrap()
                .replace("\r\n", "\n"), // autocrlf on Windows checkouts
            "a\nmain\nfeature\n"
        );
        let st = super::super::status(d.path()).await.unwrap().unwrap();
        assert!(st.files.iter().all(|f| f.code != 'U'));
        finish(d.path()).await.unwrap();
        assert_eq!(merging(d.path()).await, None);
    }

    #[tokio::test]
    async fn start_over_brings_the_conflict_back() {
        let d = diverged();
        merge(d.path(), "feature").await.unwrap();
        resolve(d.path(), "a.txt", 0, None, Side::Theirs)
            .await
            .unwrap();
        restart(d.path(), "a.txt").await.unwrap();
        let f = conflict_file(d.path(), "a.txt").await.unwrap();
        assert!(
            f.segments
                .iter()
                .any(|s| matches!(s, Segment::Conflict { .. }))
        );
    }

    #[tokio::test]
    async fn abort_goes_back_to_before_the_merge() {
        let d = diverged();
        merge(d.path(), "feature").await.unwrap();
        abort(d.path()).await.unwrap();
        assert_eq!(merging(d.path()).await, None);
        assert_eq!(
            std::fs::read_to_string(d.path().join("a.txt"))
                .unwrap()
                .replace("\r\n", "\n"), // autocrlf on Windows checkouts
            "a\nmain\n"
        );
    }

    #[tokio::test]
    async fn a_file_deleted_on_one_side_resolves_whole() {
        let d = repo_with_commit();
        git(d.path(), &["checkout", "-q", "-b", "feature"]);
        git(d.path(), &["rm", "-q", "a.txt"]);
        git(d.path(), &["commit", "-q", "-m", "rm"]);
        git(d.path(), &["checkout", "-q", "main"]);
        std::fs::write(d.path().join("a.txt"), "a\nchanged\n").unwrap();
        git(d.path(), &["commit", "-q", "-am", "edit"]);
        assert!(merge(d.path(), "feature").await.unwrap());
        assert!(
            conflict_file(d.path(), "a.txt")
                .await
                .unwrap()
                .segments
                .is_empty()
        );
        resolve_file(d.path(), "a.txt", Side::Theirs).await.unwrap();
        assert!(!d.path().join("a.txt").exists());
        finish(d.path()).await.unwrap();
    }

    #[tokio::test]
    async fn crlf_lines_keep_their_endings() {
        let d = repo_with_commit();
        let file = d.path().join("c.txt");
        std::fs::write(
            &file,
            "x\r\n<<<<<<< a\r\no\r\n=======\r\nt\r\n>>>>>>> b\r\ny\r\n",
        )
        .unwrap();
        // Not a real merge: resolve only rewrites the file and stages it.
        resolve(d.path(), "c.txt", 0, None, Side::Ours)
            .await
            .unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "x\r\no\r\ny\r\n");
    }

    #[test]
    fn a_heading_underline_inside_a_diff3_conflict_is_not_its_separator() {
        let text = "<<<<<<< HEAD\nTitle\n=======\n||||||| base\nOld\n=======\nNew\n>>>>>>> b\n";
        let s = segments(&parse(text).unwrap());
        assert_eq!(
            s,
            [Segment::Conflict {
                ours: vec!["Title".into(), "=======".into()],
                base: Some(vec!["Old".into()]),
                theirs: vec!["New".into()]
            }]
        );
    }

    #[test]
    fn ambiguous_markers_make_the_file_whole_only() {
        // Two-way markers with a second separator: which one is real can't be told.
        assert!(parse("<<<<<<< a\nx\n=======\ny\n=======\nz\n>>>>>>> b\n").is_none());
    }

    #[tokio::test]
    async fn a_conflict_that_changed_on_disk_is_not_resolved() {
        let d = diverged();
        merge(d.path(), "feature").await.unwrap();
        let stale = Some((vec!["other".to_string()], vec!["feature".to_string()]));
        assert!(
            resolve(d.path(), "a.txt", 0, stale, Side::Ours)
                .await
                .is_err()
        );
        let fresh = Some((vec!["main".to_string()], vec!["feature".to_string()]));
        resolve(d.path(), "a.txt", 0, fresh, Side::Ours)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn mark_resolved_stages_a_file_fixed_by_hand() {
        let d = diverged();
        merge(d.path(), "feature").await.unwrap();
        std::fs::write(d.path().join("a.txt"), "a\nby hand\n").unwrap();
        mark_resolved(d.path(), "a.txt").await.unwrap();
        finish(d.path()).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(d.path().join("a.txt")).unwrap(),
            "a\nby hand\n"
        );
    }

    #[tokio::test]
    async fn merging_again_mid_merge_is_an_error_not_conflicts() {
        let d = diverged();
        merge(d.path(), "feature").await.unwrap();
        assert!(merge(d.path(), "feature").await.is_err());
    }
}
