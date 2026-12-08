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

/// Folder depth past which a copy stops following links (a link loop).
const MAX_DEPTH: usize = 16;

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

/// Every file under `path` (or `path` itself when it is a file), by path
/// relative to it, with its bytes. Links are followed, up to `MAX_DEPTH`.
fn files(path: &Path) -> io::Result<BTreeMap<PathBuf, Vec<u8>>> {
    /// Adds the files under `dir` to `out`, named under `rel`.
    fn walk(
        dir: &Path,
        rel: &Path,
        depth: usize,
        out: &mut BTreeMap<PathBuf, Vec<u8>>,
    ) -> io::Result<()> {
        if depth > MAX_DEPTH {
            return Err(io::Error::other("folders nested too deep (a link loop?)"));
        }
        for e in std::fs::read_dir(dir)? {
            let e = e?;
            let (p, r) = (e.path(), rel.join(e.file_name()));
            // `metadata` follows links, so a linked skill folder is copied as a folder.
            if std::fs::metadata(&p)?.is_dir() {
                walk(&p, &r, depth + 1, out)?;
            } else {
                out.insert(r, std::fs::read(&p)?);
            }
        }
        Ok(())
    }
    let mut out = BTreeMap::new();
    if std::fs::metadata(path)?.is_dir() {
        walk(path, Path::new(""), 0, &mut out)?;
    } else {
        out.insert(PathBuf::new(), std::fs::read(path)?);
    }
    Ok(out)
}

/// Whether the source has `item`, and how many files it holds (1 for a file).
pub fn count(source: &Path, item: &str) -> Option<usize> {
    files(&source.join(item)).ok().map(|f| f.len())
}

/// How `target`'s copy of `item` compares with `source`'s. None when the
/// source has no such item.
pub fn compare(source: &Path, target: &Path, item: &str) -> Option<ItemState> {
    let ours = files(&source.join(item)).ok()?;
    Some(match files(&target.join(item)) {
        Err(_) => ItemState::Missing,
        Ok(theirs) if theirs == ours => ItemState::Same,
        Ok(_) => ItemState::Differs,
    })
}

/// Copies `items` from `source` to `target`. An item the target has that
/// differs is moved to `nexum-backup/<stamp>/` first; an identical one is
/// left alone. Returns how many items were moved to the backup.
pub fn copy(source: &Path, target: &Path, items: &[&str], stamp: &str) -> io::Result<usize> {
    if let Some(bad) = items.iter().find(|i| !ITEMS.contains(i)) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("not a shared item: {bad}"),
        ));
    }
    let mut moved = 0;
    for item in items {
        // Read the whole source item first: a failure here changes nothing.
        let Ok(ours) = files(&source.join(item)) else {
            continue;
        };
        let to = target.join(item);
        if std::fs::symlink_metadata(&to).is_ok() {
            if files(&to).is_ok_and(|theirs| theirs == ours) {
                continue;
            }
            let backup = target.join(BACKUP_DIR).join(stamp);
            std::fs::create_dir_all(&backup)?;
            std::fs::rename(&to, backup.join(item))?;
            moved += 1;
        }
        for (rel, bytes) in ours {
            let path = if rel.as_os_str().is_empty() {
                to.clone()
            } else {
                to.join(rel)
            };
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(path, bytes)?;
        }
    }
    Ok(moved)
}

/// Hooks in `settings_json` whose command names the source folder:
/// `~/.claude`, `$HOME/.claude` or `source_dir` itself.
pub fn hook_warnings(settings_json: &str, source_dir: &Path) -> Vec<HookWarning> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(settings_json) else {
        return Vec::new();
    };
    let dir = source_dir.to_string_lossy();
    let names = [
        "~/.claude",
        "$HOME/.claude",
        "${HOME}/.claude",
        dir.as_ref(),
    ];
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
                && names.iter().any(|n| cmd.contains(n))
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
