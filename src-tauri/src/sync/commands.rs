//! Tauri commands for sync. Phase 3 Task 8: sign-in to the Nexum account,
//! sign-out and status. Device and pairing commands join them later.

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::SyncError;
use super::auth::{AuthStatus, REDIRECT_PORTS, listen_once, pkce, random_state, sign_in_url};
use crate::commands::{ApiError, AppState};

/// What the sync settings show.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    /// This build has Clerk and Supabase identifiers (`sync.toml`).
    pub configured: bool,
    #[serde(flatten)]
    pub auth: AuthStatus,
}

/// Signs in through the system browser and waits for the redirect (up to
/// 10 minutes). `close_text` is the translated "You can close this tab" for
/// the page the browser lands on.
#[tauri::command]
pub async fn sync_sign_in(
    app: AppHandle,
    state: State<'_, AppState>,
    close_text: String,
) -> Result<SyncStatus, ApiError> {
    let auth = state
        .ready()?
        .sync_auth
        .clone()
        .ok_or(SyncError::NotConfigured)?;
    let (verifier, challenge) = pkce();
    let st = random_state();
    let (addr, rx) = listen_once(REDIRECT_PORTS, &close_text).await?;
    let url = sign_in_url(auth.config(), &challenge, &st, addr.port());
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|e| SyncError::SignInFailed(e.to_string()))?;
    // The listener drops the sender when it times out.
    let cb = rx
        .await
        .map_err(|_| SyncError::SignInFailed("timed out".into()))?;
    auth.exchange(&cb.code_for(&st)?, &verifier, addr.port())
        .await?;
    sync_status(state).await
}

/// Signs out of the Nexum account. Local data stays.
#[tauri::command]
pub async fn sync_sign_out(state: State<'_, AppState>) -> Result<(), ApiError> {
    if let Some(auth) = &state.ready()?.sync_auth {
        auth.sign_out().await?;
    }
    Ok(())
}

/// Whether sync is configured, signed in and allowed.
#[tauri::command]
pub async fn sync_status(state: State<'_, AppState>) -> Result<SyncStatus, ApiError> {
    Ok(match &state.ready()?.sync_auth {
        Some(auth) => SyncStatus {
            configured: true,
            auth: auth.status().await?,
        },
        None => SyncStatus {
            configured: false,
            auth: AuthStatus {
                signed_in: false,
                email: None,
                enabled: false,
            },
        },
    })
}
