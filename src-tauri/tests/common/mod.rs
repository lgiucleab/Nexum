//! Helpers shared by integration tests.

use std::path::PathBuf;

/// Path of the compiled `fake_cli` example. `CARGO_TARGET_TMPDIR` is
/// `<target>/tmp`, which works with any target dir and cargo's build-dir layout.
pub fn fake_cli() -> PathBuf {
    let profile = if cfg!(debug_assertions) {
        "debug"
    } else {
        "release"
    };
    let exe = if cfg!(windows) {
        "fake_cli.exe"
    } else {
        "fake_cli"
    };
    PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
        .parent()
        .unwrap()
        .join(profile)
        .join("examples")
        .join(exe)
}

/// Path of a recorded Claude fixture.
pub fn claude_fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/claude")
        .join(name)
}
