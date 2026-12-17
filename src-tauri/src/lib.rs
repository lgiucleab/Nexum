//! Nexum core library: builds the Tauri application and registers the
//! commands the frontend can call. Feature modules (adapters, permissions,
//! PTY, ...) are added here as the phases progress.

pub mod accounts;
pub mod adapters;
pub mod attachments;
pub mod browser;
pub mod commands;
pub mod editors;
pub mod events;
pub mod files;
pub mod git;
pub mod keep_awake;
pub mod layouts;
pub mod market;
pub mod market_commands;
pub mod ponytail;
pub mod process;
pub mod profile;
pub mod projects;
pub mod queue;
pub mod relay;
pub mod sealed;
pub mod sessions;
pub mod storage;
pub mod sync;
pub mod tasks;
pub mod teams;
pub mod undo;
pub mod usage;

/// Builds and runs the Tauri application. Called from `main.rs`, and as the
/// mobile entry point (unused today, kept because Tauri expects it).
#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// Picks rustls' crypto provider once. reqwest brings aws-lc-rs and the updater
/// brings ring; with both enabled rustls cannot choose and panics on the first
/// TLS connection (relay, sync, sign-in).
pub fn install_tls_provider() {
    // An error only means a provider is already installed, which is fine.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

pub fn run() {
    // Before anything else: Finder and desktop launchers give a bare PATH.
    adapters::discovery::adopt_login_shell_path();
    install_tls_provider();
    tauri::Builder::default()
        // Only Rust calls it (`projects_pick_folder`); no JS permission is granted.
        .plugin(tauri_plugin_dialog::init())
        // Only Rust calls it (open a skill folder or OpenCode's config); no JS permission.
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(adapters::pty::PtyService::default())
        .manage(market::service::MarketState::default())
        .manage(attachments::Picked::default())
        .manage(relay::client::PhoneControl::default())
        .manage(browser::LoadTag::default())
        .setup(|app| {
            use tauri::{Emitter, Manager};
            let data_dir = app.path().app_data_dir()?;
            app.manage(commands::AppState::open(data_dir));
            if let Ok(r) = &app.state::<commands::AppState>().0 {
                let handle = app.handle().clone();
                r.sessions.tasks.set_listener(Box::new(move |list| {
                    let _ = handle.emit("tasks://changed", list);
                }));
            }
            sync::commands::start(app.handle());
            relay::client::start_saved(app.handle());
            teams::commands::start_watcher(app.handle());
            usage::probe::start(app.handle());
            keep_awake::start(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_status,
            market_commands::market_items,
            market_commands::market_details,
            market_commands::market_marketplaces,
            market_commands::market_run,
            sync::commands::sync_plan,
            sync::commands::sync_checkout,
            sync::commands::sync_checkout_close,
            sync::commands::sync_billing_portal,
            sync::commands::sync_resume,
            market_commands::market_sync_get,
            market_commands::market_sync_set,
            market_commands::market_synced,
            market_commands::market_terminal,
            market_commands::market_open_folder,
            market_commands::market_open_opencode_config,
            market_commands::market_forget,
            commands::pty_open_shell,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
            commands::tasks_list,
            commands::tasks_stop,
            commands::tasks_dismiss,
            commands::accounts_list,
            commands::accounts_add,
            commands::accounts_update,
            commands::shared_config_status,
            commands::shared_config_copy,
            commands::accounts_remove,
            commands::accounts_status,
            commands::clients_check,
            commands::clients_install,
            commands::accounts_login,
            commands::projects_list,
            commands::projects_add,
            commands::projects_remove,
            commands::editors_list,
            commands::editor_open,
            commands::queue_list,
            commands::queue_add,
            commands::queue_remove,
            sync::commands::queue_claim,
            commands::notify,
            commands::sessions_list,
            commands::sessions_create,
            commands::sessions_messages,
            commands::sessions_send,
            commands::messages_search,
            relay::commands::phone_status,
            teams::commands::teams_list,
            teams::commands::team_create,
            teams::commands::team_set_auto,
            teams::commands::team_send_handover,
            teams::commands::team_dismiss_handover,
            relay::commands::phone_enable,
            relay::commands::phone_disable,
            commands::attachments_read,
            commands::attachments_pick,
            commands::attachments_stage,
            commands::sessions_answer_permission,
            commands::sessions_stop,
            commands::sessions_set_options,
            commands::usage_latest,
            commands::usage_history,
            commands::projects_pick_folder,
            commands::projects_set_path,
            commands::sessions_continue_here,
            commands::sessions_hand_off,
            commands::sessions_side_context,
            commands::sessions_open_as_chat,
            commands::sessions_update,
            commands::sessions_delete,
            commands::sessions_fork,
            commands::sections_list,
            commands::sections_create,
            commands::sections_rename,
            commands::sections_delete,
            commands::sessions_open_cli,
            commands::sessions_close_cli,
            commands::commands_list,
            commands::commands_add,
            commands::commands_remove,
            commands::commands_run,
            commands::layouts_get,
            commands::layouts_save,
            commands::sessions_delete_worktree,
            commands::git_status,
            commands::git_files,
            commands::git_counts,
            commands::git_worktree_counts,
            commands::git_commit,
            commands::git_pull,
            commands::git_push,
            commands::git_init,
            commands::git_write_message,
            commands::review_diff,
            commands::review_apply,
            commands::review_file,
            commands::git_merge_worktree,
            commands::git_open_pr,
            commands::git_pull_merge,
            commands::git_merge_end,
            commands::conflict_file,
            commands::conflict_resolve,
            commands::conflict_restart,
            commands::conflict_mark_resolved,
            commands::open_link,
            browser::browser_open,
            browser::browser_bounds,
            browser::browser_hide,
            browser::browser_go,
            commands::open_project_file,
            commands::ponytail_band,
            commands::chat_undo,
            commands::ponytail_board,
            commands::files_read,
            commands::search_project,
            sync::commands::sync_sign_in,
            sync::commands::sync_sign_out,
            sync::commands::sync_sign_in_cancel,
            sync::commands::sync_email_send,
            sync::commands::sync_email_sign_in,
            sync::commands::sync_status,
            sync::commands::sync_setup,
            sync::commands::sync_setup_confirm,
            sync::commands::sync_join_request,
            sync::commands::sync_join_poll,
            sync::commands::sync_join_finish,
            sync::commands::sync_pending,
            sync::commands::sync_approve,
            sync::commands::sync_reject,
            sync::commands::sync_recover,
            sync::commands::sync_devices,
            sync::commands::sync_remove_device,
            sync::commands::sync_rename_device,
            sync::commands::sync_wipe,
            sync::commands::sync_delete_account,
            sync::commands::sync_start_again,
            sync::commands::sync_merge_candidates,
            sync::commands::sync_merge,
            profile::commands::profile_get,
            profile::commands::profile_set_photo,
            profile::commands::profile_clear_photo,
            profile::commands::profile_set_names,
        ])
        // Window focus is a reason to sync now.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(true) = event {
                use tauri::Manager;
                if let Ok(ready) = &window.app_handle().state::<commands::AppState>().0
                    && let Some(sync) = &ready.sync
                {
                    sync.signal(sync::engine::Signal::Focus);
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // Stop every CLI and shell before the process exits, so none is orphaned.
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                app.state::<adapters::pty::PtyService>().kill_all();
                keep_awake::release();
                if let Ok(ready) = &app.state::<commands::AppState>().0 {
                    tauri::async_runtime::block_on(ready.sessions.shutdown_all());
                }
            }
        });
}
