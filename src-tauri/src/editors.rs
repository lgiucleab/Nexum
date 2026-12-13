//! Detects the code editors installed on this machine and opens a project
//! folder in one. Detection only checks that an app bundle or an executable
//! exists (never reads editor config), and the editor is started with an
//! argument list, never a shell string.

use crate::adapters::discovery::find_in;
use crate::commands::ApiError;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// How an editor is started.
#[derive(Debug, Clone)]
enum Launch {
    /// macOS: `open -a <bundle> <folder>`.
    MacApp(PathBuf),
    /// Elsewhere: `<command> <folder>`.
    Command(PathBuf),
}

/// A detected code editor.
#[derive(Debug, Clone)]
pub struct Editor {
    pub id: &'static str,
    pub name: &'static str,
    launch: Launch,
}

/// Fixed order: id, display name, macOS bundle names, command name.
const KNOWN: &[(&str, &str, &[&str], &str)] = &[
    ("vscode", "VS Code", &["Visual Studio Code.app"], "code"),
    ("cursor", "Cursor", &["Cursor.app"], "cursor"),
    ("zed", "Zed", &["Zed.app"], "zed"),
    ("windsurf", "Windsurf", &["Windsurf.app"], "windsurf"),
    ("sublime", "Sublime Text", &["Sublime Text.app"], "subl"),
    (
        "idea",
        "IntelliJ IDEA",
        &["IntelliJ IDEA.app", "IntelliJ IDEA CE.app"],
        "idea",
    ),
    ("webstorm", "WebStorm", &["WebStorm.app"], "webstorm"),
];

/// The installed editors, in the fixed list order. If `app_dirs` is not
/// empty (macOS) an editor counts when its bundle is in one of them;
/// otherwise when its command is on `path`.
pub fn detect(app_dirs: &[PathBuf], path: Option<&OsStr>) -> Vec<Editor> {
    KNOWN
        .iter()
        .filter_map(|&(id, name, bundles, cmd)| {
            let launch = if app_dirs.is_empty() {
                find_in(cmd, None, path.map(OsString::from), &[]).map(Launch::Command)
            } else {
                app_dirs
                    .iter()
                    .flat_map(|r| bundles.iter().map(move |b| r.join(b)))
                    .find(|p| p.is_dir())
                    .map(Launch::MacApp)
            }?;
            Some(Editor { id, name, launch })
        })
        .collect()
}

/// The program and arguments that open `folder` in `editor`. The folder is
/// always one argument, so spaces or `;` in it are harmless.
pub fn launch_args(editor: &Editor, folder: &Path) -> (PathBuf, Vec<OsString>) {
    match &editor.launch {
        Launch::MacApp(bundle) => (
            PathBuf::from("open"),
            vec!["-a".into(), bundle.into(), folder.into()],
        ),
        Launch::Command(cmd) => (cmd.clone(), vec![folder.into()]),
    }
}

/// The editors installed on this machine right now.
pub fn detect_here() -> Vec<Editor> {
    let mut app_dirs = Vec::new();
    if cfg!(target_os = "macos") {
        app_dirs.push(PathBuf::from("/Applications"));
        if let Some(h) = std::env::var_os("HOME") {
            app_dirs.push(Path::new(&h).join("Applications"));
        }
    }
    // Read PATH on each call: `adopt_login_shell_path` rewrites it first thing in `run()`,
    // so a copy taken earlier would be the launcher's bare PATH.
    detect(&app_dirs, std::env::var_os("PATH").as_deref())
}

/// Starts editor `id` on `folder`; `editor.not_found` if it isn't installed.
pub fn open(id: &str, folder: &Path) -> Result<(), ApiError> {
    open_with(detect_here(), id, folder)
}

/// Testable core of [`open`]: the detected editors are a parameter.
fn open_with(editors: Vec<Editor>, id: &str, folder: &Path) -> Result<(), ApiError> {
    let editor = editors
        .iter()
        .find(|e| e.id == id)
        .ok_or_else(|| ApiError::new("editor.not_found", format!("editor {id} not installed")))?;
    let (program, args) = launch_args(editor, folder);
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: `.cmd` shims flash no console
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| ApiError::new("editor.failed", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Makes an empty executable-looking file called `name` in `dir`.
    fn fake_exe(dir: &Path, name: &str) {
        let p = dir.join(if cfg!(windows) {
            format!("{name}.exe")
        } else {
            name.into()
        });
        std::fs::write(&p, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    fn ids(editors: &[Editor]) -> Vec<&'static str> {
        editors.iter().map(|e| e.id).collect()
    }

    #[test]
    fn detect_orders_by_the_fixed_list() {
        let dir = tempfile::tempdir().unwrap();
        fake_exe(dir.path(), "zed");
        fake_exe(dir.path(), "code");
        assert_eq!(
            ids(&detect(&[], Some(dir.path().as_os_str()))),
            ["vscode", "zed"]
        );
    }

    #[test]
    fn detect_finds_mac_bundles() {
        let apps = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(apps.path().join("Cursor.app")).unwrap();
        std::fs::create_dir_all(apps.path().join("IntelliJ IDEA CE.app")).unwrap();
        let found = detect(&[apps.path().to_path_buf()], None);
        assert_eq!(ids(&found), ["cursor", "idea"]);
    }

    #[test]
    fn detect_finds_nothing() {
        let empty = tempfile::tempdir().unwrap();
        assert!(detect(&[], Some(empty.path().as_os_str())).is_empty());
        assert!(detect(&[empty.path().to_path_buf()], None).is_empty());
    }

    #[test]
    fn launch_args_pass_the_folder_as_one_argument() {
        let editor = Editor {
            id: "vscode",
            name: "VS Code",
            launch: if cfg!(target_os = "macos") {
                Launch::MacApp(PathBuf::from("/Applications/Visual Studio Code.app"))
            } else {
                Launch::Command(PathBuf::from("code"))
            },
        };
        let folder = Path::new("/tmp/my project; rm -rf");
        let (_, args) = launch_args(&editor, folder);
        assert_eq!(args.last().unwrap(), folder.as_os_str());
        assert_eq!(args.len(), if cfg!(target_os = "macos") { 3 } else { 1 });
    }

    #[test]
    fn editor_open_rejects_unknown_id() {
        let err = open_with(vec![], "nope", Path::new("/tmp")).unwrap_err();
        assert_eq!(err.code, "editor.not_found");
    }
}
