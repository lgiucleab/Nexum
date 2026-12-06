//! Finds the official CLIs on disk. PATH alone is not enough: bun and npm
//! often install into folders that GUI apps do not see on PATH (for example
//! `~/.bun/bin` on macOS), and on Windows the CLIs are `.cmd` shims, which the
//! `which` crate resolves through `PATHEXT`.

use super::ClientKind;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// Executable name of each CLI (without extension).
pub fn binary_name(client: ClientKind) -> &'static str {
    match client {
        ClientKind::Claude => "claude",
        ClientKind::Codex => "codex",
        ClientKind::Gemini => "gemini",
        ClientKind::OpenCode => "opencode",
    }
}

/// Environment variables that point a CLI at an account's config folder
/// `dir`. Some CLIs need several (OpenCode keeps its login in the XDG data
/// folder, so all XDG folders are moved under `dir`).
pub fn isolation_env(client: ClientKind, dir: &Path) -> Vec<(&'static str, PathBuf)> {
    match client {
        ClientKind::Claude => vec![("CLAUDE_CONFIG_DIR", dir.to_path_buf())],
        ClientKind::Codex => vec![("CODEX_HOME", dir.to_path_buf())],
        // Gemini treats this as its home: config lives in `<dir>/.gemini`.
        ClientKind::Gemini => vec![("GEMINI_CLI_HOME", dir.to_path_buf())],
        // OPENCODE_CONFIG_DIR alone is not enough: the login lives in the data folder.
        ClientKind::OpenCode => vec![
            ("XDG_CONFIG_HOME", dir.join("config")),
            ("XDG_DATA_HOME", dir.join("data")),
            ("XDG_STATE_HOME", dir.join("state")),
            ("XDG_CACHE_HOME", dir.join("cache")),
        ],
    }
}

/// Folders searched after PATH, in order. Built from the home folder and,
/// on Windows, `%APPDATA%`.
pub fn known_dirs(home: Option<&Path>, appdata: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(h) = home {
        for rel in [
            &[".bun", "bin"][..],
            &[".npm-global", "bin"],
            &[".local", "bin"],
        ] {
            dirs.push(rel.iter().fold(h.to_path_buf(), |p, part| p.join(part)));
        }
    }
    if cfg!(unix) {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
    }
    if let Some(a) = appdata {
        dirs.push(a.join("npm"));
    }
    dirs
}

/// Finds `client`'s executable: the user override first, then PATH, then [`known_dirs`].
pub fn find_cli(client: ClientKind, override_path: Option<&Path>) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    let appdata = std::env::var_os("APPDATA");
    find_in(
        binary_name(client),
        override_path,
        std::env::var_os("PATH"),
        &known_dirs(
            home.as_deref().map(Path::new),
            appdata.as_deref().map(Path::new),
        ),
    )
}

/// Testable core of [`find_cli`]: every input that depends on the machine is a parameter.
pub fn find_in(
    name: &str,
    override_path: Option<&Path>,
    path_env: Option<OsString>,
    extra_dirs: &[PathBuf],
) -> Option<PathBuf> {
    if let Some(p) = override_path {
        // An explicit user choice wins, but only if it still exists.
        return p.is_file().then(|| p.to_path_buf());
    }
    let cwd = std::env::current_dir().ok()?;
    let search = |paths: OsString| which::which_in(name, Some(paths), &cwd).ok();
    if let Some(found) = path_env.and_then(search) {
        return Some(found);
    }
    let extra = std::env::join_paths(extra_dirs.iter().filter(|d| d.is_dir())).ok()?;
    search(extra)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// Creates an executable file named `name` in `dir` (with `.cmd` on Windows).
    fn fake_exe(dir: &Path, name: &str) -> PathBuf {
        let p = dir.join(if cfg!(windows) {
            format!("{name}.cmd")
        } else {
            name.to_string()
        });
        fs::write(&p, "echo fake").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        }
        p
    }

    #[test]
    fn find_cli_prefers_override() {
        let d = tempfile::tempdir().unwrap();
        let on_path = tempfile::tempdir().unwrap();
        fake_exe(on_path.path(), "claude");
        let custom = fake_exe(d.path(), "my-claude");
        let found = find_in(
            "claude",
            Some(&custom),
            Some(on_path.path().as_os_str().into()),
            &[],
        );
        assert_eq!(found, Some(custom));
    }

    #[test]
    fn find_cli_checks_bun_and_npm_folders() {
        let home = tempfile::tempdir().unwrap();
        let bun_bin = home.path().join(".bun").join("bin");
        fs::create_dir_all(&bun_bin).unwrap();
        let exe = fake_exe(&bun_bin, "codex");
        let empty_path = tempfile::tempdir().unwrap();
        let dirs = known_dirs(Some(home.path()), None);
        assert!(dirs.contains(&bun_bin));
        let found = find_in(
            "codex",
            None,
            Some(empty_path.path().as_os_str().into()),
            &dirs,
        );
        assert_eq!(
            found.map(|p| p.canonicalize().unwrap()),
            Some(exe.canonicalize().unwrap())
        );
    }

    #[test]
    fn find_cli_returns_none_when_missing() {
        let empty = tempfile::tempdir().unwrap();
        assert_eq!(
            find_in(
                "definitely-not-a-cli",
                None,
                Some(empty.path().as_os_str().into()),
                &[]
            ),
            None
        );
    }

    #[cfg(windows)]
    #[test]
    fn discovery_resolves_cmd_shim_on_windows() {
        let d = tempfile::tempdir().unwrap();
        let exe = fake_exe(d.path(), "claude");
        let found = find_in("claude", None, Some(d.path().as_os_str().into()), &[]);
        assert_eq!(
            found.map(|p| p.canonicalize().unwrap()),
            Some(exe.canonicalize().unwrap())
        );
    }

    #[test]
    fn isolation_env_known_for_all_clients() {
        let d = Path::new("/acc");
        assert_eq!(
            isolation_env(ClientKind::Claude, d),
            vec![("CLAUDE_CONFIG_DIR", d.to_path_buf())]
        );
        assert_eq!(
            isolation_env(ClientKind::Codex, d),
            vec![("CODEX_HOME", d.to_path_buf())]
        );
        assert_eq!(
            isolation_env(ClientKind::Gemini, d),
            vec![("GEMINI_CLI_HOME", d.to_path_buf())]
        );
        assert_eq!(
            isolation_env(ClientKind::OpenCode, d),
            vec![
                ("XDG_CONFIG_HOME", d.join("config")),
                ("XDG_DATA_HOME", d.join("data")),
                ("XDG_STATE_HOME", d.join("state")),
                ("XDG_CACHE_HOME", d.join("cache")),
            ]
        );
    }
}
