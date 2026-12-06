//! Git worktrees for sessions: each one gets its own folder and a `nexum/`
//! branch, so agents working in parallel never touch the same files.

use super::{GitError, READ_TIMEOUT, WRITE_TIMEOUT, run};
use std::ffi::OsStr;
use std::path::Path;

/// The longest slug kept from a session title.
const MAX_SLUG: usize = 40;

/// `nexum/<slug of title>`, with `-2`, `-3`, … appended while `taken` says
/// the name is in use. The slug keeps lowercase ASCII letters and digits;
/// every other run of characters becomes one `-`.
pub fn branch_name(title: &str, taken: impl Fn(&str) -> bool) -> String {
    let mut slug = String::new();
    for c in title.chars().map(|c| c.to_ascii_lowercase()) {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            slug.push(c);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    slug.truncate(MAX_SLUG); // ASCII only, so any index is a char boundary
    let slug = match slug.trim_matches('-') {
        "" => "session",
        s => s,
    };
    let base = format!("nexum/{slug}");
    let mut name = base.clone();
    let mut n = 2;
    while taken(&name) {
        name = format!("{base}-{n}");
        n += 1;
    }
    name
}

/// Whether `branch` exists in `repo`.
pub async fn branch_exists(repo: &Path, branch: &str) -> bool {
    let r = format!("refs/heads/{branch}");
    run(
        repo,
        &["rev-parse", "--verify", "--quiet", &r],
        READ_TIMEOUT,
    )
    .await
    .is_ok()
}

/// Creates a worktree at `path` on a new `branch` from HEAD. If git fails
/// after making the branch (a checkout error, a timeout), the branch and
/// any partial folder are removed again; an existing branch is never touched.
pub async fn add(repo: &Path, path: &Path, branch: &str) -> Result<(), GitError> {
    if branch_exists(repo, branch).await {
        return Err(GitError::Failed(format!("branch {branch} already exists")));
    }
    let args: [&OsStr; 6] = [
        "worktree".as_ref(),
        "add".as_ref(),
        "-b".as_ref(),
        branch.as_ref(),
        path.as_os_str(),
        "HEAD".as_ref(),
    ];
    if let Err(e) = run(repo, &args, WRITE_TIMEOUT).await {
        let _ = remove(repo, path, branch).await;
        let _ = std::fs::remove_dir_all(path);
        return Err(e);
    }
    Ok(())
}

/// Removes the worktree at `path` and deletes its branch, uncommitted work
/// included. Parts already gone are skipped.
pub async fn remove(repo: &Path, path: &Path, branch: &str) -> Result<(), GitError> {
    if path.exists() {
        let args: [&OsStr; 4] = [
            "worktree".as_ref(),
            "remove".as_ref(),
            "--force".as_ref(),
            path.as_os_str(),
        ];
        run(repo, &args, WRITE_TIMEOUT).await?;
    }
    if branch_exists(repo, branch).await {
        run(repo, &["branch", "-D", branch], READ_TIMEOUT).await?;
    }
    run(repo, &["worktree", "prune"], READ_TIMEOUT)
        .await
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::testing::{git, repo_with_commit};
    use std::process::Command;

    /// Whether `branch` exists in `repo`.
    fn has_branch(repo: &Path, branch: &str) -> bool {
        Command::new("git")
            .args([
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("refs/heads/{branch}"),
            ])
            .current_dir(repo)
            .status()
            .unwrap()
            .success()
    }

    #[test]
    fn branch_name_slugs_and_dedupes() {
        let free = |_: &str| false;
        assert_eq!(
            branch_name("Fix PATH on Finder launch!", free),
            "nexum/fix-path-on-finder-launch"
        );
        assert_eq!(branch_name("¿Qué?", free), "nexum/qu");
        assert_eq!(branch_name("", free), "nexum/session");
        assert_eq!(
            branch_name("fix", |b: &str| b == "nexum/fix"),
            "nexum/fix-2"
        );
        assert_eq!(
            branch_name("fix", |b: &str| b != "nexum/fix-3"),
            "nexum/fix-3"
        );
        let long = branch_name(&"abcdefghij ".repeat(6), free);
        assert!(long.len() <= 46 && !long.ends_with('-'), "{long}");
    }

    /// Adds a worktree under `parent` and removes it again.
    async fn round_trip(parent: &Path) {
        let repo = repo_with_commit();
        let path = parent.join("wt");
        add(repo.path(), &path, "nexum/x").await.unwrap();
        assert!(path.join("a.txt").exists());
        assert!(has_branch(repo.path(), "nexum/x"));
        remove(repo.path(), &path, "nexum/x").await.unwrap();
        assert!(!path.exists());
        assert!(!has_branch(repo.path(), "nexum/x"));
        // Removing again (folder already gone) is not an error.
        remove(repo.path(), &path, "nexum/x").await.unwrap();
        git(repo.path(), &["status"]);
    }

    #[tokio::test]
    async fn failed_add_leaves_no_branch() {
        let repo = repo_with_commit();
        // A required smudge filter that fails: git makes the branch, then the checkout fails.
        git(repo.path(), &["config", "filter.bad.clean", "cat"]);
        git(repo.path(), &["config", "filter.bad.smudge", "false"]);
        git(repo.path(), &["config", "filter.bad.required", "true"]);
        std::fs::write(repo.path().join(".gitattributes"), "*.txt filter=bad\n").unwrap();
        git(repo.path(), &["add", "-A"]);
        git(repo.path(), &["commit", "-q", "-m", "attrs"]);
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("wt");
        assert!(add(repo.path(), &path, "nexum/x").await.is_err());
        assert!(!has_branch(repo.path(), "nexum/x"));
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn add_never_deletes_an_existing_branch() {
        let repo = repo_with_commit();
        git(repo.path(), &["branch", "nexum/x"]);
        let d = tempfile::tempdir().unwrap();
        assert!(
            add(repo.path(), &d.path().join("wt"), "nexum/x")
                .await
                .is_err()
        );
        assert!(has_branch(repo.path(), "nexum/x"));
    }

    #[tokio::test]
    async fn worktree_add_and_remove_round_trip() {
        let d = tempfile::tempdir().unwrap();
        round_trip(d.path()).await;
    }

    #[tokio::test]
    async fn worktree_in_folder_with_spaces() {
        let d = tempfile::tempdir().unwrap();
        let odd = d.path().join("N exum é");
        std::fs::create_dir_all(&odd).unwrap();
        round_trip(&odd).await;
    }
}
