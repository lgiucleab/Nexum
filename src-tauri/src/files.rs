//! Project files for the Changes view's file tree: path checks that keep
//! every open and search inside the project folder and out of the CLIs'
//! private folders (rule 2).

use std::io;
use std::path::{Path, PathBuf};

/// Why a project file can't be read or saved.
#[derive(Debug, thiserror::Error)]
pub enum FileError {
    #[error("not a file of this project")]
    Outside,
    #[error("this file belongs to a CLI's own settings")]
    Private,
    #[error("file too large to preview")]
    TooLarge,
    #[error("not a text file")]
    NotText,
    #[error(transparent)]
    Io(#[from] io::Error),
}

/// `rel` under `dir`, if it is a relative path to an existing file or folder
/// that stays inside `dir` once links and `..` are resolved. Returns the
/// joined path (not the canonical one: on Windows that is a `\\?\` path some
/// apps can't open).
pub fn inside(dir: &Path, rel: &str) -> Option<PathBuf> {
    if Path::new(rel).is_absolute() {
        return None;
    }
    let joined = dir.join(rel);
    let full = joined.canonicalize().ok()?;
    full.starts_with(dir.canonicalize().ok()?).then_some(joined)
}

/// Whether `path` is in a folder where a CLI (or Nexum) keeps its own settings
/// and sign-in, or is one of the `.claude*` files in the home folder. Nexum
/// never reads or writes those, even when a project folder contains them.
/// `extra` are more such folders: Nexum's data folder and account folders.
pub fn is_private(path: &Path, home: &Path, extra: &[PathBuf]) -> bool {
    match path.canonicalize() {
        Ok(path) => private_canonical(&path, home, extra),
        Err(_) => true,
    }
}

/// The private folders, canonical: the CLIs' own, then `extra`. One that
/// doesn't exist yet is placed under the canonical home folder, so it still
/// compares right where home is behind a link (macOS `/var`).
fn private_roots(home: &Path, extra: &[PathBuf]) -> Vec<PathBuf> {
    let canon_home = canon(home);
    let canon = |p: &Path| {
        p.canonicalize().unwrap_or_else(|_| {
            p.strip_prefix(home)
                .map(|rel| canon_home.join(rel))
                .unwrap_or_else(|_| p.to_path_buf())
        })
    };
    [
        home.join(".claude"),
        home.join(".codex"),
        home.join(".gemini"),
        home.join(".config").join("opencode"),
        home.join(".local").join("share").join("opencode"),
    ]
    .iter()
    .chain(extra)
    .map(|r| canon(r))
    .collect()
}

/// `p` canonical, or as given when it doesn't exist.
fn canon(p: &Path) -> PathBuf {
    p.canonicalize().unwrap_or_else(|_| p.to_path_buf())
}

/// `is_private` for a path that is already canonical (or will be, once created).
fn private_canonical(path: &Path, home: &Path, extra: &[PathBuf]) -> bool {
    if private_roots(home, extra)
        .iter()
        .any(|r| path.starts_with(r))
    {
        return true;
    }
    path.parent() == Some(&canon(home))
        && path
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with(".claude"))
}

/// Git pathspecs that leave out every private folder (and the home `.claude*`
/// files) found inside `dir`, so a search never makes git read them.
pub fn private_within(dir: &Path, home: &Path, extra: &[PathBuf]) -> Vec<String> {
    let dir = canon(dir);
    // Pathspecs use `/` on every OS.
    let slash = |rel: &Path| {
        rel.components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/")
    };
    let mut out: Vec<String> = private_roots(home, extra)
        .iter()
        .filter_map(|r| r.strip_prefix(&dir).ok())
        .filter(|rel| !rel.as_os_str().is_empty())
        .map(|rel| format!(":(exclude,literal){}", slash(rel)))
        .collect();
    if let Ok(rel) = canon(home).strip_prefix(&dir) {
        let at = slash(rel);
        out.push(if at.is_empty() {
            ":(exclude,glob).claude*".into()
        } else {
            format!(":(exclude,glob){at}/.claude*")
        });
    }
    out
}

/// Resolves `rel` in `dir` for a read or a save, refusing private files.
pub fn resolve(
    dir: &Path,
    rel: &str,
    home: &Path,
    extra: &[PathBuf],
) -> Result<PathBuf, FileError> {
    let path = inside(dir, rel).ok_or(FileError::Outside)?;
    if is_private(&path, home, extra) {
        return Err(FileError::Private);
    }
    // A folder holding a private one: renaming or trashing it would take that along.
    let full = canon(&path);
    if private_roots(home, extra)
        .iter()
        .any(|r| r.starts_with(&full))
    {
        return Err(FileError::Private);
    }
    Ok(path)
}

/// The largest file the right panel previews (1 MiB).
pub const MAX_PREVIEW: u64 = 1024 * 1024;

/// A project file's text for the read-only preview: resolved like `resolve`
/// (inside `dir`, links followed, private files refused), at most
/// `MAX_PREVIEW` bytes and valid UTF-8.
pub fn read_text(
    dir: &Path,
    rel: &str,
    home: &Path,
    extra: &[PathBuf],
) -> Result<String, FileError> {
    let path = resolve(dir, rel, home, extra)?;
    let meta = std::fs::metadata(&path)?;
    if !meta.is_file() {
        return Err(FileError::NotText);
    }
    if meta.len() > MAX_PREVIEW {
        return Err(FileError::TooLarge);
    }
    String::from_utf8(std::fs::read(&path)?).map_err(|_| FileError::NotText)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// `read_text` on `rel` in `d`, with no private folders but the CLIs' own.
    fn read(d: &Path, rel: &str) -> Result<String, FileError> {
        let none: [PathBuf; 0] = [];
        read_text(d, rel, Path::new("/nonexistent-home"), &none)
    }

    #[test]
    fn read_text_reads_a_project_file() {
        let (_t, d) = setup();
        assert_eq!(read(&d, "src/a.ts").unwrap(), "let a = 1;\n");
    }

    #[test]
    fn read_text_refuses_dot_dot_and_absolute_paths() {
        let (_t, d) = setup();
        assert!(matches!(
            read(&d, "../outside.txt"),
            Err(FileError::Outside)
        ));
        let abs = d.join("src/a.ts").to_string_lossy().into_owned();
        assert!(matches!(read(&d, &abs), Err(FileError::Outside)));
    }

    #[cfg(unix)]
    #[test]
    fn read_text_refuses_a_link_out_of_the_folder() {
        let (t, d) = setup();
        std::os::unix::fs::symlink(t.path().join("outside.txt"), d.join("link.txt")).unwrap();
        assert!(matches!(read(&d, "link.txt"), Err(FileError::Outside)));
    }

    #[test]
    fn read_text_refuses_big_and_binary_files() {
        let (_t, d) = setup();
        fs::write(d.join("big.txt"), vec![b'a'; MAX_PREVIEW as usize + 1]).unwrap();
        assert!(matches!(read(&d, "big.txt"), Err(FileError::TooLarge)));
        fs::write(d.join("bin.dat"), [0xff, 0xfe, 0x00, 0x01]).unwrap();
        assert!(matches!(read(&d, "bin.dat"), Err(FileError::NotText)));
        assert!(
            matches!(read(&d, "src"), Err(FileError::NotText)),
            "a folder is no text"
        );
    }

    /// A temp folder with a `project` folder holding `src/a.ts`, and a file beside it.
    fn setup() -> (tempfile::TempDir, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let d = t.path().join("project");
        fs::create_dir_all(d.join("src")).unwrap();
        fs::write(d.join("src/a.ts"), "let a = 1;\n").unwrap();
        fs::write(t.path().join("outside.txt"), "").unwrap();
        (t, d)
    }

    #[test]
    fn inside_keeps_paths_in_the_folder() {
        let (_t, d) = setup();
        assert_eq!(inside(&d, "src/a.ts"), Some(d.join("src/a.ts")));
        assert!(inside(&d, "../outside.txt").is_none());
        assert!(inside(&d, "missing.ts").is_none());
        let abs = d.join("src/a.ts").to_string_lossy().into_owned();
        assert!(inside(&d, &abs).is_none(), "absolute paths are refused");
    }

    #[test]
    fn cli_folders_and_home_claude_files_are_private() {
        let t = tempfile::tempdir().unwrap();
        let home = t.path();
        for f in [
            ".claude/settings.json",
            ".codex/config.toml",
            "data/db",
            "code/a.ts",
        ] {
            fs::create_dir_all(home.join(f).parent().unwrap()).unwrap();
            fs::write(home.join(f), "").unwrap();
        }
        fs::write(home.join(".claude.json"), "").unwrap();
        let extra = [home.join("data")];
        // A project at the home folder still can't reach them.
        let private =
            |rel: &str| matches!(resolve(home, rel, home, &extra), Err(FileError::Private));
        assert!(private(".claude/settings.json"));
        assert!(private(".codex/config.toml"));
        assert!(private(".claude.json"));
        assert!(private("data/db"));
        assert!(resolve(home, "code/a.ts", home, &extra).is_ok());
    }

    #[test]
    fn a_folder_holding_a_private_one_is_private_too() {
        let t = tempfile::tempdir().unwrap();
        let home = t.path();
        fs::create_dir_all(home.join(".config/opencode")).unwrap();
        fs::create_dir_all(home.join(".config/other")).unwrap();
        let none: [PathBuf; 0] = [];
        // Trashing or renaming `.config` would take OpenCode's folder along.
        assert!(matches!(
            resolve(home, ".config", home, &none),
            Err(FileError::Private)
        ));
        assert!(resolve(home, ".config/other", home, &none).is_ok());
        assert_eq!(
            private_within(home, home, &none).len(),
            6,
            "5 CLI roots + home .claude* files"
        );
    }
}
