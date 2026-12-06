//! Nexum binary entry point. Delegates to the library so the same code can
//! be reused by tests and (later) by the `nexum mcp-permission` subcommand.

// Prevents an extra console window on Windows in release builds. Do not remove.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Starts the desktop app.
fn main() {
    nexum_lib::run()
}
