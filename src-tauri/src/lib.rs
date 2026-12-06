//! Nexum core library: builds the Tauri application and registers the
//! commands the frontend can call. Feature modules (adapters, permissions,
//! PTY, ...) are added here as the phases progress.

pub mod adapters;
pub mod commands;
pub mod events;

/// Builds and runs the Tauri application. Called from `main.rs`, and as the
/// mobile entry point (unused today, kept because Tauri expects it).
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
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
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
