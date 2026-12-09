//! Project files for the IDE view and the Files tab: path checks that keep
//! every read, write and open inside the project folder and out of the CLIs'
//! private folders (rule 2), text reads and saves with a size limit, and the
//! IDE tree's create, rename and move-to-Trash.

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
    #[error("a file or folder with that name already exists")]
    Exists,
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

/// `is_private` for a path that is already canonical (or will be, once created).
fn private_canonical(path: &Path, home: &Path, extra: &[PathBuf]) -> bool {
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

/// Where a new file or folder named by `rel` goes: its parent folder must
/// exist inside `dir`, the name must be a plain name, nothing may be there
/// yet, and the result can't be (or be in) a private folder.
pub fn new_path(
    dir: &Path,
    rel: &str,
    home: &Path,
    extra: &[PathBuf],
) -> Result<PathBuf, FileError> {
    let rel_path = Path::new(rel);
    // `file_name` is None for "", "..", "a/.." and roots: no plain name.
    let name = rel_path.file_name().ok_or(FileError::Outside)?;
    let parent = rel_path.parent().unwrap_or(Path::new(""));
    let parent = inside(dir, &parent.to_string_lossy())
        .filter(|p| p.is_dir())
        .ok_or(FileError::Outside)?;
    let canonical = parent.canonicalize()?.join(name);
    if private_canonical(&canonical, home, extra) {
        return Err(FileError::Private);
    }
    let path = parent.join(name);
    if path.symlink_metadata().is_ok() {
        return Err(FileError::Exists);
    }
    Ok(path)
}

/// Creates an empty file, or a folder, at a path from `new_path`.
pub fn create(path: &Path, folder: bool) -> Result<(), FileError> {
    if folder {
        fs::create_dir(path)?;
    } else {
        // create_new: never truncate a file that appeared since the check.
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)?;
    }
    Ok(())
}

/// Moves a file or folder (from `resolve`) to a path from `new_path`.
pub fn rename(from: &Path, to: &Path) -> Result<(), FileError> {
    fs::rename(from, to)?;
    Ok(())
}

/// Moves a file or folder (from `resolve`) to the system Trash / Recycle Bin.
pub fn trash(path: &Path) -> Result<(), FileError> {
    trash::delete(path).map_err(|e| FileError::Io(io::Error::other(e.to_string())))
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
    fn new_names_stay_in_the_folder_out_of_private_ones_and_never_overwrite() {
        let (_t, d) = setup();
        let home = d.parent().unwrap();
        let none: [PathBuf; 0] = [];
        let new = |rel: &str| new_path(&d, rel, home, &none);
        assert_eq!(new("src/b.ts").unwrap(), d.join("src/b.ts"));
        assert!(matches!(new("src/a.ts"), Err(FileError::Exists)));
        assert!(matches!(new("../x.ts"), Err(FileError::Outside)));
        assert!(matches!(new("missing/x.ts"), Err(FileError::Outside)));
        assert!(matches!(new("src/.."), Err(FileError::Outside)));
        assert!(matches!(new(""), Err(FileError::Outside)));
        // A project at the home folder can't create a CLI's folder or files.
        let in_home = |rel: &str| new_path(home, rel, home, &none);
        assert!(matches!(in_home(".claude"), Err(FileError::Private)));
        assert!(matches!(in_home(".claude.json"), Err(FileError::Private)));
        assert!(in_home("notes.md").is_ok());
    }

    #[test]
    fn creates_and_renames_files_and_folders() {
        let (_t, d) = setup();
        create(&d.join("src/b.ts"), false).unwrap();
        assert_eq!(fs::read_to_string(d.join("src/b.ts")).unwrap(), "");
        create(&d.join("lib"), true).unwrap();
        assert!(d.join("lib").is_dir());
        assert!(
            create(&d.join("src/b.ts"), false).is_err(),
            "never overwrites"
        );
        rename(&d.join("src/b.ts"), &d.join("lib/c.ts")).unwrap();
        assert!(d.join("lib/c.ts").is_file() && !d.join("src/b.ts").exists());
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
