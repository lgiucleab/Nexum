//! Nexum core library: builds the Tauri application and registers the
//! commands the frontend can call. Feature modules (adapters, permissions,
//! PTY, ...) are added here as the phases progress.

pub mod accounts;
pub mod adapters;
pub mod commands;
pub mod events;
pub mod projects;
pub mod sessions;
pub mod storage;
pub mod usage;

/// Builds and runs the Tauri application. Called from `main.rs`, and as the
/// mobile entry point (unused today, kept because Tauri expects it).
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before anything else: Finder and desktop launchers give a bare PATH.
    adapters::discovery::adopt_login_shell_path();
    tauri::Builder::default()
        .manage(adapters::pty::PtyService::default())
        .manage(commands::ChatSessions::default())
        .invoke_handler(tauri::generate_handler![
            commands::pty_open_shell,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
            commands::chat_start,
            commands::chat_send,
            commands::chat_answer_permission,
            commands::chat_stop,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // Stop every CLI and shell before the process exits, so none is orphaned.
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                app.state::<adapters::pty::PtyService>().kill_all();
                let chats = app.state::<commands::ChatSessions>();
                tauri::async_runtime::block_on(chats.shutdown_all());
            }
        });
}
