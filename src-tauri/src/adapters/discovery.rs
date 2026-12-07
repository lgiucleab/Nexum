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

/// Environment variables every child process of `client` gets on top of
/// Nexum's own: the CLI's folder first on PATH (an npm or bun CLI runs
/// through `node`/`bun`, which usually sits next to it) and, for an
/// isolated account, `isolation_env`. `config_dir` `None` is the user's
/// default login: no isolation variable, so the CLI uses its own folder.
pub fn account_env(
    client: ClientKind,
    cli: &Path,
    config_dir: Option<&Path>,
) -> Vec<(OsString, OsString)> {
    let mut env = Vec::new();
    if let Some(dir) = cli.parent() {
        let current = std::env::var_os("PATH").unwrap_or_default();
        if let Some(path) = merge_paths(&dir.as_os_str().to_owned(), &current) {
            env.push(("PATH".into(), path));
        }
    }
    if let Some(dir) = config_dir {
        for (k, v) in isolation_env(client, dir) {
            env.push((k.into(), v.into_os_string()));
        }
    }
    env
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
            // OpenCode's install script (opencode.ai/v2/install).
            &[".opencode", "bin"],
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
    // Codex's install.ps1 default (%LOCALAPPDATA%\Programs\OpenAI\Codex\bin).
    // shortcut: assumes LOCALAPPDATA is the default <home>\AppData\Local; pass it in if users move it.
    if let (true, Some(h)) = (cfg!(windows), home) {
        let rel = ["AppData", "Local", "Programs", "OpenAI", "Codex", "bin"];
        dirs.push(rel.iter().fold(h.to_path_buf(), |p, part| p.join(part)));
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

/// Marks the PATH in the login shell's output, so banners printed by the
/// user's rc files are ignored.
const PATH_MARK: &str = "__NEXUM_PATH__";

/// Returns the PATH that `shell` sets up as a login shell, or `None` if it
/// fails, prints no marked PATH, or takes longer than `timeout`.
/// Needed because apps started from Finder or a desktop launcher get a bare
/// PATH without the user's node, bun or Homebrew folders.
pub fn login_shell_path(shell: &Path, timeout: std::time::Duration) -> Option<OsString> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    let script = format!("printf '{PATH_MARK}%s{PATH_MARK}' \"$PATH\"");
    let mut child = Command::new(shell)
        .args(["-l", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    // Read on a thread so a shell whose rc files block cannot freeze startup.
    std::thread::spawn(move || {
        let mut out = String::new();
        let _ = stdout.read_to_string(&mut out);
        let _ = tx.send(out);
    });
    let Ok(out) = rx.recv_timeout(timeout) else {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    let _ = child.wait();
    let path = out.split(PATH_MARK).nth(1)?;
    (!path.is_empty()).then(|| OsString::from(path))
}

/// Joins `first` and then the entries of `then` that `first` does not have.
pub fn merge_paths(first: &OsString, then: &OsString) -> Option<OsString> {
    let mut dirs: Vec<PathBuf> = std::env::split_paths(first).collect();
    for d in std::env::split_paths(then) {
        if !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    std::env::join_paths(dirs).ok()
}

/// On macOS/Linux, merges the login shell's PATH into Nexum's own, so CLI
/// discovery and every child process see the user's usual tools.
/// Must run at startup, before any other thread exists.
pub fn adopt_login_shell_path() {
    #[cfg(unix)]
    {
        let shell = std::env::var_os("SHELL").unwrap_or_else(|| "/bin/sh".into());
        let Some(login) = login_shell_path(Path::new(&shell), std::time::Duration::from_secs(3))
        else {
            return;
        };
        let current = std::env::var_os("PATH").unwrap_or_default();
        if let Some(merged) = merge_paths(&login, &current) {
            // SAFETY: called first thing in `run`, before Tauri or tokio start
            // any thread, so nothing can read the environment concurrently.
            unsafe { std::env::set_var("PATH", merged) };
        }
    }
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
    fn known_dirs_include_installer_folders() {
        let h = Path::new("/home/u");
        let dirs = known_dirs(Some(h), None);
        assert!(dirs.contains(&h.join(".local").join("bin")));
        assert!(dirs.contains(&h.join(".opencode").join("bin")));
        if cfg!(windows) {
            let codex = ["AppData", "Local", "Programs", "OpenAI", "Codex", "bin"];
            assert!(dirs.contains(&codex.iter().fold(h.to_path_buf(), |p, c| p.join(c))));
        }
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

    #[cfg(unix)]
    #[test]
    fn login_shell_path_reads_sh() {
        let p = login_shell_path(Path::new("/bin/sh"), std::time::Duration::from_secs(5))
            .expect("a PATH from /bin/sh");
        assert!(std::env::split_paths(&p).any(|d| d == Path::new("/usr/bin")));
    }

    #[cfg(unix)]
    #[test]
    fn login_shell_path_ignores_noise_and_gives_up_on_hangs() {
        let d = tempfile::tempdir().unwrap();
        let noisy = d.path().join("noisy");
        fs::write(
            &noisy,
            "#!/bin/sh\necho 'Welcome!'\nprintf '__NEXUM_PATH__/a:/b__NEXUM_PATH__'\necho bye\n",
        )
        .unwrap();
        let hangs = d.path().join("hangs");
        fs::write(&hangs, "#!/bin/sh\nsleep 30\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        for f in [&noisy, &hangs] {
            fs::set_permissions(f, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let t = std::time::Duration::from_secs(2);
        assert_eq!(login_shell_path(&noisy, t), Some(OsString::from("/a:/b")));
        let start = std::time::Instant::now();
        assert_eq!(login_shell_path(&hangs, t), None);
        assert!(start.elapsed() < std::time::Duration::from_secs(4));
    }

    #[test]
    fn merge_paths_puts_first_ahead_without_duplicates() {
        let join = |v: &[&str]| std::env::join_paths(v).unwrap();
        let merged = merge_paths(&join(&["/x", "/usr/bin"]), &join(&["/usr/bin", "/y"])).unwrap();
        let dirs: Vec<PathBuf> = std::env::split_paths(&merged).collect();
        assert_eq!(dirs, ["/x", "/usr/bin", "/y"].map(PathBuf::from));
    }
}
