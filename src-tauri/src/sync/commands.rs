//! Tauri commands for sync. Phase 3 Task 8: sign-in to the Nexum account,
//! sign-out and status. Task 9: setup, pairing, recovery, the device list,
//! removal and wiping. Task 10: the first-join merge.

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use uuid::Uuid;

use super::SyncError;
use super::auth::{AuthStatus, REDIRECT_PORTS, listen_once, pkce, random_state, sign_in_url};
use super::devices::{DeviceInfo, Devices, JoinState, Pending};
use super::merge::{self, MergePair};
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

/// The device flows, or `sync.disabled` when this build has no sync config.
fn devices(state: &State<'_, AppState>) -> Result<std::sync::Arc<Devices>, ApiError> {
    Ok(state
        .ready()?
        .sync_devices
        .clone()
        .ok_or(SyncError::NotConfigured)?)
}

/// First device: returns the recovery key text, shown once.
#[tauri::command]
pub async fn sync_setup(state: State<'_, AppState>) -> Result<String, ApiError> {
    Ok(devices(&state)?.setup().await?)
}

/// The user typed the recovery key's last group back; sync starts.
#[tauri::command]
pub async fn sync_setup_confirm(
    state: State<'_, AppState>,
    last_group: String,
) -> Result<(), ApiError> {
    Ok(devices(&state)?.setup_confirm(&last_group)?)
}

/// Posts this device as waiting to join.
#[tauri::command]
pub async fn sync_join_request(state: State<'_, AppState>) -> Result<(), ApiError> {
    Ok(devices(&state)?.join_request().await?)
}

/// Where the join stands, with the code once an existing device answered.
#[tauri::command]
pub async fn sync_join_poll(state: State<'_, AppState>) -> Result<JoinState, ApiError> {
    Ok(devices(&state)?.join_poll().await?)
}

/// Completes an approved join (the user confirmed the codes matched).
#[tauri::command]
pub async fn sync_join_finish(state: State<'_, AppState>) -> Result<(), ApiError> {
    Ok(devices(&state)?.join_finish().await?)
}

/// Devices waiting for this device's approval.
#[tauri::command]
pub async fn sync_pending(state: State<'_, AppState>) -> Result<Vec<Pending>, ApiError> {
    Ok(devices(&state)?.pending().await?)
}

/// Approves a waiting device after the user compared the codes.
#[tauri::command]
pub async fn sync_approve(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    Ok(devices(&state)?.approve(id).await?)
}

/// Rejects a waiting device.
#[tauri::command]
pub async fn sync_reject(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    Ok(devices(&state)?.reject(id).await?)
}

/// Joins with the recovery key.
#[tauri::command]
pub async fn sync_recover(state: State<'_, AppState>, text: String) -> Result<(), ApiError> {
    Ok(devices(&state)?.recover(&text).await?)
}

/// The trusted devices.
#[tauri::command]
pub async fn sync_devices(state: State<'_, AppState>) -> Result<Vec<DeviceInfo>, ApiError> {
    Ok(devices(&state)?.list().await?)
}

/// Removes a device and rotates the sync key.
#[tauri::command]
pub async fn sync_remove_device(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    Ok(devices(&state)?.remove(id).await?)
}

/// Deletes all synced data on the server. Local data stays.
#[tauri::command]
pub async fn sync_wipe(state: State<'_, AppState>) -> Result<(), ApiError> {
    Ok(devices(&state)?.wipe().await?)
}

/// After a wipe elsewhere: sets up again; returns the new recovery key text.
#[tauri::command]
pub async fn sync_start_again(state: State<'_, AppState>) -> Result<String, ApiError> {
    Ok(devices(&state)?.start_again().await?)
}

/// Likely duplicates between this device's data and the synced data.
#[tauri::command]
pub async fn sync_merge_candidates(state: State<'_, AppState>) -> Result<Vec<MergePair>, ApiError> {
    Ok(state.ready()?.db.with(merge::candidates)?)
}

/// Merges the picked pairs (possibly none) and queues this device's data.
#[tauri::command]
pub async fn sync_merge(state: State<'_, AppState>, picks: Vec<MergePair>) -> Result<(), ApiError> {
    Ok(merge::merge(&state.ready()?.db, &picks)?)
}
