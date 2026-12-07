//! `clients_check`: a CLI found on PATH is reported installed, with no
//! install method computed (the probe runs only for missing CLIs).

use nexum_lib::adapters::ClientKind;
use nexum_lib::commands::clients_check;

#[test]
fn check_reports_installed_when_cli_on_path() {
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join(if cfg!(windows) {
        "gemini.cmd"
    } else {
        "gemini"
    });
    std::fs::write(&exe, "#!/bin/sh\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let path = std::env::join_paths(std::iter::once(dir.path().to_path_buf()).chain(
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()),
    ))
    .unwrap();
    // SAFETY: the only test in this binary, so no other thread reads the environment.
    unsafe { std::env::set_var("PATH", path) };
    let c = clients_check(ClientKind::Gemini);
    assert!(c.installed);
    assert_eq!(c.method, None);
}
