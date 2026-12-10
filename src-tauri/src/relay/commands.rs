//! Phone control commands for the settings dialog: status (with the QR code
//! as SVG), turning it on (a fresh pairing key, which needs the Nexum account)
//! and off (the relay forgets the channel, the key is deleted, phones must
//! pair again). "Forget phones" in the UI is off then on. A forget that
//! can't reach the server is remembered and retried at the next start or
//! turn-on, so phones end on "pair again" rather than "offline" forever.

use serde::Serialize;
use tauri::{AppHandle, State};

use super::client::{KEY_SECRET, PhoneControl, PhoneInfo, saved_key};
use super::crypto::RelayKey;
use crate::commands::{ApiError, AppState, Ready};
use crate::sync::transport::TokenSource;

/// What the Phone settings show.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneStatus {
    /// Whether phone control is on.
    pub enabled: bool,
    /// Whether the Nexum account is signed in (needed to turn it on).
    pub signed_in: bool,
    /// The pairing link, while on. Holds the key: shown only as the QR code.
    pub link: Option<String>,
    /// The link as an SVG QR code.
    pub qr_svg: Option<String>,
    pub phones: Vec<PhoneInfo>,
}

/// The `sync_secrets` name of a channel still to be forgotten on the server.
const PENDING_FORGET: &str = "relay_forget";

/// `POST /v1/relay/<what>?channel=` with the account's token; whether it succeeded.
async fn relay_post(r: &Ready, what: &str, channel: &str) -> bool {
    let Some(sync) = &r.sync else { return false };
    let Ok(token) = sync.auth.token().await else {
        return false;
    };
    let url = format!(
        "{}/v1/relay/{what}?channel={channel}",
        sync.auth.config().base()
    );
    reqwest::Client::new()
        .post(url)
        .bearer_auth(token)
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .is_ok_and(|res| res.status().is_success())
}

/// Retries a forget that failed earlier; drops the marker once it worked.
pub async fn retry_forget(r: &Ready) {
    let Ok(Some(channel)) = crate::sync::secret_get(&r.db, PENDING_FORGET) else {
        return;
    };
    let channel = String::from_utf8_lossy(&channel).into_owned();
    if relay_post(r, "forget", &channel).await {
        let _ = crate::sync::secret_delete(&r.db, PENDING_FORGET);
    }
}

/// The pairing link for `key`: the key rides in the fragment, which browsers never send.
fn link(r: &Ready, key: &RelayKey) -> Option<String> {
    let sync = r.sync.as_ref()?;
    Some(format!("{}/m/#{}", sync.auth.config().base(), key.to_b64()))
}

/// `text` as an SVG QR code.
fn qr(text: &str) -> Option<String> {
    let code = qrcode::QrCode::new(text.as_bytes()).ok()?;
    Some(
        code.render::<qrcode::render::svg::Color>()
            .min_dimensions(200, 200)
            .quiet_zone(true)
            .build(),
    )
}

/// The current status.
async fn status(r: &Ready, control: &PhoneControl) -> PhoneStatus {
    let signed_in = match &r.sync {
        Some(s) => s.auth.status().await.is_ok_and(|a| a.signed_in),
        None => false,
    };
    let key = saved_key(&r.db);
    let link = key.as_ref().and_then(|k| link(r, k));
    PhoneStatus {
        enabled: key.is_some(),
        signed_in,
        qr_svg: link.as_deref().and_then(qr),
        link,
        phones: control.phones.list(crate::storage::now_ms()),
    }
}

/// Phone control's status.
#[tauri::command]
pub async fn phone_status(
    state: State<'_, AppState>,
    control: State<'_, PhoneControl>,
) -> Result<PhoneStatus, ApiError> {
    Ok(status(state.ready()?, &control).await)
}

/// Turns phone control on with a fresh key. Needs the Nexum account.
#[tauri::command]
pub async fn phone_enable(
    app: AppHandle,
    state: State<'_, AppState>,
    control: State<'_, PhoneControl>,
) -> Result<PhoneStatus, ApiError> {
    let r = state.ready()?;
    if !status(r, &control).await.signed_in {
        return Err(ApiError::new(
            "phone.sign_in",
            "phone control needs the Nexum account",
        ));
    }
    retry_forget(r).await;
    let key = RelayKey::generate();
    // Claimed before the QR is shown, so a phone that scans at once finds it.
    if !relay_post(r, "register", &key.channel()).await {
        return Err(ApiError::new(
            "phone.unreachable",
            "couldn't reach the sync server",
        ));
    }
    crate::sync::secret_put(&r.db, KEY_SECRET, key.to_b64().as_bytes())
        .map_err(|e| ApiError::from_sync(&e))?;
    control.phones.clear();
    control.start(app.clone(), key);
    Ok(status(r, &control).await)
}

/// Turns phone control off: the relay forgets the channel (retried later if
/// the server can't be reached) and the key is deleted, so every paired
/// phone must pair again.
#[tauri::command]
pub async fn phone_disable(
    state: State<'_, AppState>,
    control: State<'_, PhoneControl>,
) -> Result<PhoneStatus, ApiError> {
    let r = state.ready()?;
    control.stop();
    if let Some(key) = saved_key(&r.db)
        && !relay_post(r, "forget", &key.channel()).await
    {
        crate::sync::secret_put(&r.db, PENDING_FORGET, key.channel().as_bytes())
            .map_err(|e| ApiError::from_sync(&e))?;
    }
    crate::sync::secret_delete(&r.db, KEY_SECRET).map_err(|e| ApiError::from_sync(&e))?;
    control.phones.clear();
    Ok(status(r, &control).await)
}
