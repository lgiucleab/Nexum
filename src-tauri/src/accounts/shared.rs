//! Shared account config: copies a fixed allowlist of a Claude account's own
//! files (CLAUDE.md, settings, skills…) to other accounts, moving what it
//! replaces to a dated backup first. Nothing outside the allowlist is opened,
//! so sign-ins, `.claude.json` and history are never read (rule 2).

use serde::Serialize;
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};

/// The only names ever read or written, relative to an account's folder.
pub const ITEMS: [&str; 6] = [
    "CLAUDE.md",
    "settings.json",
    "skills",
    "agents",
    "commands",
    "output-styles",
];

/// Where replaced items go, inside the target account's folder.
pub const BACKUP_DIR: &str = "nexum-backup";

/// How a target's copy of an item compares with the source's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemState {
    Same,
    Differs,
    Missing,
}

/// A hook command that names the source account's own folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HookWarning {
    pub event: String,
    pub command: String,
}

/// The folder a Claude account keeps its config in: its own, or the CLI's
/// default (`$CLAUDE_CONFIG_DIR` when set, else `~/.claude`).
pub fn account_dir(config_dir: Option<&Path>, home: &Path) -> PathBuf {
    match config_dir {
        Some(d) => d.to_path_buf(),
        None => std::env::var_os("CLAUDE_CONFIG_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".claude")),
    }
}

/// One thing inside an item: a file (by its path) or a link (by its target).
/// Links are never followed, so nothing outside the item is ever read.
#[derive(Debug, PartialEq)]
enum Entry {
    File(PathBuf),
    Link(PathBuf),
}

/// Everything under `path` (or `path` itself), by path relative to it.
fn entries(path: &Path) -> io::Result<BTreeMap<PathBuf, Entry>> {
    /// Adds what is under `dir` to `out`, named under `rel`.
    fn walk(dir: &Path, rel: &Path, out: &mut BTreeMap<PathBuf, Entry>) -> io::Result<()> {
        for e in std::fs::read_dir(dir)? {
            let e = e?;
            let (p, r) = (e.path(), rel.join(e.file_name()));
            // `file_type` doesn't follow links: a link is recorded, not entered.
            let ft = e.file_type()?;
            if ft.is_symlink() {
                out.insert(r, Entry::Link(std::fs::read_link(&p)?));
            } else if ft.is_dir() {
                walk(&p, &r, out)?;
            } else {
                out.insert(r, Entry::File(p));
            }
        }
        Ok(())
    }
    let mut out = BTreeMap::new();
    let ft = std::fs::symlink_metadata(path)?.file_type();
    if ft.is_symlink() {
        out.insert(PathBuf::new(), Entry::Link(std::fs::read_link(path)?));
    } else if ft.is_dir() {
        walk(path, Path::new(""), &mut out)?;
    } else {
        out.insert(PathBuf::new(), Entry::File(path.to_path_buf()));
    }
    Ok(out)
}

/// Whether two items hold the same names, link targets and file bytes.
/// Files are read one pair at a time, and only when their sizes match.
fn same(a: &BTreeMap<PathBuf, Entry>, b: &BTreeMap<PathBuf, Entry>) -> bool {
    let len = |p: &Path| std::fs::metadata(p).map(|m| m.len()).ok();
    a.len() == b.len() && a.iter().zip(b).all(|((ra, ea), (rb, eb))| {
        ra == rb
            && match (ea, eb) {
                (Entry::Link(x), Entry::Link(y)) => x == y,
                (Entry::File(x), Entry::File(y)) => {
                    len(x).is_some()
                        && len(x) == len(y)
                        && matches!((std::fs::read(x), std::fs::read(y)), (Ok(p), Ok(q)) if p == q)
                }
                _ => false,
            }
    })
}

/// Whether the source has `item`, and how many files and links it holds.
pub fn count(source: &Path, item: &str) -> Option<usize> {
    entries(&source.join(item)).ok().map(|e| e.len())
}

/// How `target`'s copy of `item` compares with `source`'s. None when the
/// source has no such item.
pub fn compare(source: &Path, target: &Path, item: &str) -> Option<ItemState> {
    let ours = entries(&source.join(item)).ok()?;
    let to = target.join(item);
    if std::fs::symlink_metadata(&to).is_err() {
        return Some(ItemState::Missing);
    }
    Some(match entries(&to) {
        Ok(theirs) if same(&ours, &theirs) => ItemState::Same,
        _ => ItemState::Differs,
    })
}

/// Makes a link at `path` pointing at `target`, as the source had it.
// shortcut: a relative link pointing outside its item may dangle in the
// target account; resolve it against the source if users report that.
fn make_link(target: &Path, path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    return std::os::unix::fs::symlink(target, path);
    #[cfg(windows)]
    {
        // Windows needs to know whether the link is to a folder.
        let to = path.parent().map(|p| p.join(target)).unwrap_or_default();
        if std::fs::metadata(to).is_ok_and(|m| m.is_dir()) {
            std::os::windows::fs::symlink_dir(target, path)
        } else {
            std::os::windows::fs::symlink_file(target, path)
        }
    }
}

/// Writes `ours` at `to`. `fs::copy` keeps permissions, so scripts stay runnable.
fn write_item(to: &Path, ours: &BTreeMap<PathBuf, Entry>) -> io::Result<()> {
    for (rel, entry) in ours {
        let path = if rel.as_os_str().is_empty() {
            to.to_path_buf()
        } else {
            to.join(rel)
        };
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        match entry {
            Entry::File(src) => drop(std::fs::copy(src, &path)?),
            Entry::Link(target) => make_link(target, &path)?,
        }
    }
    Ok(())
}

/// Removes whatever is at `path` (a folder, file or link); missing is fine.
fn remove(path: &Path) {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => drop(std::fs::remove_dir_all(path)),
        Ok(_) => drop(std::fs::remove_file(path)),
        Err(_) => {}
    }
}

/// Copies `items` from `source` to `target`. An item the target has that
/// differs is moved to `nexum-backup/<stamp>/` first (`<stamp>-2`… if that
/// folder exists); an identical one is left alone. If writing fails, the
/// target's own item is put back. Returns how many items were backed up.
pub fn copy(source: &Path, target: &Path, items: &[&str], stamp: &str) -> io::Result<usize> {
    if let Some(bad) = items.iter().find(|i| !ITEMS.contains(i)) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("not a shared item: {bad}"),
        ));
    }
    let mut backup: Option<PathBuf> = None;
    let mut moved = 0;
    for item in items {
        let ours = match entries(&source.join(item)) {
            Ok(e) => e,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e),
        };
        let to = target.join(item);
        let mut saved = None;
        if std::fs::symlink_metadata(&to).is_ok() {
            if entries(&to).is_ok_and(|theirs| same(&ours, &theirs)) {
                continue;
            }
            let dir = match &backup {
                Some(d) => d.clone(),
                None => {
                    // A fresh folder per copy, so an earlier backup is never overwritten.
                    let root = target.join(BACKUP_DIR);
                    let d = (1..)
                        .map(|n| {
                            root.join(if n == 1 {
                                stamp.to_string()
                            } else {
                                format!("{stamp}-{n}")
                            })
                        })
                        .find(|d| !d.exists())
                        .expect("an unused name");
                    std::fs::create_dir_all(&d)?;
                    backup.insert(d).clone()
                }
            };
            std::fs::rename(&to, dir.join(item))?;
            moved += 1;
            saved = Some(dir.join(item));
        }
        if let Err(e) = write_item(&to, &ours) {
            remove(&to);
            if let Some(b) = saved {
                let _ = std::fs::rename(b, &to);
            }
            return Err(e);
        }
    }
    Ok(moved)
}

/// Lowercased on Windows (paths are case-insensitive there), with `/` only.
fn norm(s: &str) -> String {
    let s = s.replace('\\', "/");
    if cfg!(windows) { s.to_lowercase() } else { s }
}

/// Hooks in `settings_json` whose command names the source folder:
/// `~/.claude` (or its `$HOME` / `%USERPROFILE%` forms) or `source_dir`.
pub fn hook_warnings(settings_json: &str, source_dir: &Path) -> Vec<HookWarning> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(settings_json) else {
        return Vec::new();
    };
    let names: Vec<String> = [
        "~/.claude",
        "$HOME/.claude",
        "${HOME}/.claude",
        "%USERPROFILE%/.claude",
        "$env:USERPROFILE/.claude",
        &source_dir.to_string_lossy(),
    ]
    .iter()
    .map(|n| norm(n))
    .collect();
    // `~/.claude` must not match `~/.claude-work`: the name has to end there.
    let names_it = |cmd: &str| {
        let cmd = norm(cmd);
        names.iter().any(|n| {
            cmd.match_indices(n.as_str()).any(|(i, _)| {
                cmd[i + n.len()..]
                    .chars()
                    .next()
                    .is_none_or(|c| !(c.is_alphanumeric() || "-_.".contains(c)))
            })
        })
    };
    let mut out = Vec::new();
    let Some(events) = v.get("hooks").and_then(|h| h.as_object()) else {
        return out;
    };
    for (event, groups) in events {
        let groups = groups.as_array().map(Vec::as_slice).unwrap_or_default();
        for hook in groups
            .iter()
            .filter_map(|g| g.get("hooks")?.as_array())
            .flatten()
        {
            if let Some(cmd) = hook.get("command").and_then(|c| c.as_str())
                && names_it(cmd)
            {
                out.push(HookWarning {
                    event: event.clone(),
                    command: cmd.to_string(),
                });
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A source folder with every kind of item, plus files that must never move.
    fn source() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        let p = d.path();
        fs::write(p.join("CLAUDE.md"), "be brief\n").unwrap();
        fs::write(p.join("settings.json"), "{}").unwrap();
        fs::create_dir_all(p.join("skills/review")).unwrap();
        fs::write(p.join("skills/review/SKILL.md"), "review").unwrap();
        fs::write(p.join("skills/notes.md"), "n").unwrap();
        fs::write(p.join(".claude.json"), "{\"account\":1}").unwrap();
        d
    }

    #[test]
    fn counts_files_and_folders() {
        let s = source();
        assert_eq!(count(s.path(), "CLAUDE.md"), Some(1));
        assert_eq!(count(s.path(), "skills"), Some(2));
        assert_eq!(count(s.path(), "agents"), None);
    }

    #[test]
    fn compares_files_and_folders() {
        let s = source();
        let t = tempfile::tempdir().unwrap();
        assert_eq!(
            compare(s.path(), t.path(), "CLAUDE.md"),
            Some(ItemState::Missing)
        );
        assert_eq!(compare(s.path(), t.path(), "agents"), None);
        copy(s.path(), t.path(), &["CLAUDE.md", "skills"], "x").unwrap();
        assert_eq!(
            compare(s.path(), t.path(), "CLAUDE.md"),
            Some(ItemState::Same)
        );
        assert_eq!(compare(s.path(), t.path(), "skills"), Some(ItemState::Same));
        // An extra file in the target's folder is a difference too.
        fs::write(t.path().join("skills/extra.md"), "e").unwrap();
        assert_eq!(
            compare(s.path(), t.path(), "skills"),
            Some(ItemState::Differs)
        );
        fs::write(t.path().join("CLAUDE.md"), "be verbose\n").unwrap();
        assert_eq!(
            compare(s.path(), t.path(), "CLAUDE.md"),
            Some(ItemState::Differs)
        );
    }

    #[test]
    fn copy_backs_up_what_it_replaces_and_skips_what_matches() {
        let s = source();
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("CLAUDE.md"), "old\n").unwrap();
        fs::write(t.path().join("settings.json"), "{}").unwrap();
        fs::create_dir_all(t.path().join("skills/mine")).unwrap();
        fs::write(t.path().join("skills/mine/SKILL.md"), "mine").unwrap();
        let moved = copy(
            s.path(),
            t.path(),
            &["CLAUDE.md", "settings.json", "skills"],
            "2026-12-09-1430",
        )
        .unwrap();
        assert_eq!(moved, 2);
        let backup = t.path().join("nexum-backup/2026-12-09-1430");
        assert_eq!(
            fs::read_to_string(backup.join("CLAUDE.md")).unwrap(),
            "old\n"
        );
        assert!(backup.join("skills/mine/SKILL.md").exists());
        // Identical: not backed up.
        assert!(!backup.join("settings.json").exists());
        assert_eq!(
            fs::read_to_string(t.path().join("CLAUDE.md")).unwrap(),
            "be brief\n"
        );
        assert!(t.path().join("skills/review/SKILL.md").exists());
        assert!(!t.path().join("skills/mine").exists());
        // Never touched.
        assert!(!t.path().join(".claude.json").exists());
    }

    #[test]
    fn copy_refuses_names_outside_the_allowlist() {
        let s = source();
        let t = tempfile::tempdir().unwrap();
        assert!(copy(s.path(), t.path(), &[".claude.json"], "x").is_err());
        assert!(copy(s.path(), t.path(), &["../x"], "x").is_err());
        assert!(!t.path().join(".claude.json").exists());
    }

    #[test]
    fn warns_about_hooks_that_name_the_source_folder() {
        let dir = Path::new("/home/me/.claude-work");
        let json = r#"{"hooks":{
            "PostToolUse":[{"matcher":"Edit","hooks":[
                {"type":"command","command":"~/.claude/hooks/format.sh"},
                {"type":"command","command":"$CLAUDE_CONFIG_DIR/hooks/ok.sh"}]}],
            "Stop":[{"hooks":[{"type":"command","command":"/home/me/.claude-work/notify.sh"}]}]
        }}"#;
        assert_eq!(
            hook_warnings(json, dir),
            vec![
                HookWarning {
                    event: "PostToolUse".into(),
                    command: "~/.claude/hooks/format.sh".into()
                },
                HookWarning {
                    event: "Stop".into(),
                    command: "/home/me/.claude-work/notify.sh".into()
                },
            ]
        );
        assert!(hook_warnings("not json", dir).is_empty());
    }

    /// Links are copied as links: never followed, so a link to the home folder
    /// can't pull sign-in files into another account (rule 2).
    #[cfg(unix)]
    #[test]
    fn links_are_copied_as_links_never_followed() {
        let s = source();
        let secret = tempfile::tempdir().unwrap();
        fs::write(secret.path().join("private.txt"), "secret").unwrap();
        std::os::unix::fs::symlink(secret.path(), s.path().join("skills/home")).unwrap();
        // A loop must not hang or fan out.
        std::os::unix::fs::symlink("..", s.path().join("skills/review/up")).unwrap();
        assert_eq!(count(s.path(), "skills"), Some(4));
        let t = tempfile::tempdir().unwrap();
        copy(s.path(), t.path(), &["skills"], "x").unwrap();
        let link = t.path().join("skills/home");
        assert!(
            fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(fs::read_link(&link).unwrap(), secret.path());
        assert_eq!(compare(s.path(), t.path(), "skills"), Some(ItemState::Same));
    }

    /// Scripts stay runnable in the target.
    #[cfg(unix)]
    #[test]
    fn copy_keeps_the_executable_bit() {
        use std::os::unix::fs::PermissionsExt;
        let s = source();
        let run = s.path().join("skills/review/run.sh");
        fs::write(&run, "#!/bin/sh\n").unwrap();
        fs::set_permissions(&run, fs::Permissions::from_mode(0o755)).unwrap();
        let t = tempfile::tempdir().unwrap();
        copy(s.path(), t.path(), &["skills"], "x").unwrap();
        let mode = fs::metadata(t.path().join("skills/review/run.sh"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o111, 0o111);
    }

    /// Two copies with the same stamp keep both backups.
    #[test]
    fn a_second_copy_never_overwrites_a_backup() {
        let s = source();
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("CLAUDE.md"), "first\n").unwrap();
        copy(s.path(), t.path(), &["CLAUDE.md"], "same").unwrap();
        fs::write(t.path().join("CLAUDE.md"), "second\n").unwrap();
        copy(s.path(), t.path(), &["CLAUDE.md"], "same").unwrap();
        let b = t.path().join(BACKUP_DIR);
        assert_eq!(
            fs::read_to_string(b.join("same/CLAUDE.md")).unwrap(),
            "first\n"
        );
        assert_eq!(
            fs::read_to_string(b.join("same-2/CLAUDE.md")).unwrap(),
            "second\n"
        );
    }

    /// A copy that fails halfway puts the target's own item back.
    #[cfg(unix)]
    #[test]
    fn a_failed_copy_restores_the_target_item() {
        use std::os::unix::fs::PermissionsExt;
        let s = source();
        let locked = s.path().join("skills/review/SKILL.md");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        if fs::read(&locked).is_ok() {
            return; // running as root: permissions can't make the copy fail
        }
        let t = tempfile::tempdir().unwrap();
        fs::create_dir_all(t.path().join("skills/mine")).unwrap();
        fs::write(t.path().join("skills/mine/SKILL.md"), "mine").unwrap();
        assert!(copy(s.path(), t.path(), &["skills"], "x").is_err());
        assert_eq!(
            fs::read_to_string(t.path().join("skills/mine/SKILL.md")).unwrap(),
            "mine"
        );
        assert!(!t.path().join("skills/notes.md").exists());
    }

    #[test]
    fn hook_warnings_handle_windows_forms_and_name_boundaries() {
        let dir = Path::new("/home/me/.claude");
        let json = r#"{"hooks":{"Stop":[{"hooks":[
            {"type":"command","command":"%USERPROFILE%\\.claude\\hooks\\a.ps1"},
            {"type":"command","command":"~/.claude-other/b.sh"}]}]}}"#;
        let w = hook_warnings(json, dir);
        assert_eq!(w.len(), 1, "{w:?}");
        assert!(w[0].command.contains("a.ps1"));
    }

    #[test]
    fn default_login_uses_the_home_folder() {
        let home = Path::new("/home/me");
        assert_eq!(
            account_dir(Some(Path::new("/data/a1")), home),
            PathBuf::from("/data/a1")
        );
        if std::env::var_os("CLAUDE_CONFIG_DIR").is_none() {
            assert_eq!(account_dir(None, home), home.join(".claude"));
        }
    }
}
