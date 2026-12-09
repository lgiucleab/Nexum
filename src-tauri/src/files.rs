//! Project files for the IDE view and the Files tab: path checks that keep
//! every read, write and open inside the project folder and out of the CLIs'
//! private folders (rule 2), and text reads and saves with a size limit.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// The biggest file the editor opens, in bytes.
pub const MAX_BYTES: u64 = 2 * 1024 * 1024;

/// Why a project file can't be read or saved.
#[derive(Debug, thiserror::Error)]
pub enum FileError {
    #[error("not a file of this project")]
    Outside,
    #[error("this file belongs to a CLI's own settings")]
    Private,
    #[error("the file is too big to open here")]
    TooBig,
    #[error("the file isn't text")]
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
    let Ok(path) = path.canonicalize() else {
        return true;
    };
    let canon = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let roots = [
        home.join(".claude"),
        home.join(".codex"),
        home.join(".gemini"),
        home.join(".config").join("opencode"),
        home.join(".local").join("share").join("opencode"),
    ];
    if roots
        .iter()
        .chain(extra)
        .any(|r| path.starts_with(canon(r)))
    {
        return true;
    }
    path.parent() == Some(&canon(home))
        && path
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with(".claude"))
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
    Ok(path)
}

/// A text file's contents, up to `MAX_BYTES`.
pub fn read_text(path: &Path) -> Result<String, FileError> {
    if fs::metadata(path)?.len() > MAX_BYTES {
        return Err(FileError::TooBig);
    }
    let bytes = fs::read(path)?;
    // A NUL byte means binary even when it happens to be valid UTF-8.
    if bytes.contains(&0) {
        return Err(FileError::NotText);
    }
    String::from_utf8(bytes).map_err(|_| FileError::NotText)
}

/// Saves `text` over an existing file (its permissions are kept).
pub fn write_text(path: &Path, text: &str) -> Result<(), FileError> {
    if !path.is_file() {
        return Err(FileError::Outside);
    }
    fs::write(path, text)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn reads_text_and_refuses_binary_and_big_files() {
        let (_t, d) = setup();
        assert_eq!(read_text(&d.join("src/a.ts")).unwrap(), "let a = 1;\n");
        fs::write(d.join("img.bin"), [0u8, 1, 2]).unwrap();
        assert!(matches!(
            read_text(&d.join("img.bin")),
            Err(FileError::NotText)
        ));
        fs::write(d.join("big.txt"), vec![b'a'; MAX_BYTES as usize + 1]).unwrap();
        assert!(matches!(
            read_text(&d.join("big.txt")),
            Err(FileError::TooBig)
        ));
    }

    #[test]
    fn saves_over_an_existing_file_only() {
        let (_t, d) = setup();
        write_text(&d.join("src/a.ts"), "let a = 2;\n").unwrap();
        assert_eq!(
            fs::read_to_string(d.join("src/a.ts")).unwrap(),
            "let a = 2;\n"
        );
        assert!(
            write_text(&d.join("src"), "x").is_err(),
            "a folder is not saved over"
        );
    }
}
