//! Tauri commands for sync, and the background sync service: one transport
//! to the sync Worker shared by the device flows and the engine, a sink that
//! turns engine reports into `sync://*` events, and a supervisor task that
//! runs the engine on signals (start, window focus, live pings, the slow poll).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

use super::SyncError;
use super::auth::{
    AppAuth, AuthStatus, Provider, REDIRECT_PORTS, ResultTexts, await_callback, clear_if_closed,
    listen_once, pkce, random_state, sign_in_url,
};
use super::billing;
use super::devices::{DeviceInfo, Devices, JoinState, Pending, bind_account};
use super::engine::{Engine, KeyHandle, Signal, SyncSink, Warning};
use super::merge::{self, MergePair};
use super::realtime::realtime;
use super::transport::{CloudflareTransport, SyncConfig, SyncTransport, TokenSource};
use crate::commands::{ApiError, AppState};
use crate::relay::client::PhoneControl;
use crate::storage::Db;

/// Everything sync needs at runtime. Built when the database opens; the
/// engine starts in `start` once the app handle exists.
pub struct SyncParts {
    db: Arc<Db>,
    /// Nexum's data folder (the synced profile picture lives there).
    data_dir: PathBuf,
    pub auth: Arc<AppAuth>,
    pub devices: Arc<Devices>,
    transport: Arc<dyn SyncTransport>,
    keys: KeyHandle,
    signals: mpsc::Sender<Signal>,
    /// Taken by `start`.
    receiver: Mutex<Option<mpsc::Receiver<Signal>>>,
    /// Cancels the sign-in that is waiting for the browser, if any.
    sign_in_cancel: Mutex<Option<oneshot::Sender<()>>>,
}

impl SyncParts {
    /// The sync parts for `db`, or `None` when this build has no sync config.
    /// Unusable stored keys never stop the app: sync then shows as not set up.
    pub fn new(db: Arc<Db>, data_dir: PathBuf) -> Option<Self> {
        let cfg = SyncConfig::embedded().ok()?;
        let auth = Arc::new(AppAuth::new(cfg, db.clone()).ok()?);
        let transport: Arc<dyn SyncTransport> =
            Arc::new(CloudflareTransport::new(auth.config(), Box::new(auth.clone())).ok()?);
        Some(Self::build(db, data_dir, auth, transport))
    }

    /// The sync parts from an account and a transport (`new`, and tests that
    /// bring their own server).
    pub fn build(
        db: Arc<Db>,
        data_dir: PathBuf,
        auth: Arc<AppAuth>,
        transport: Arc<dyn SyncTransport>,
    ) -> Self {
        let keys = KeyHandle::default();
        let devices = Arc::new(Devices::new(db.clone(), transport.clone(), keys.clone()));
        let _ = devices.load();
        let (signals, receiver) = mpsc::channel(8);
        Self {
            db,
            data_dir,
            auth,
            devices,
            transport,
            keys,
            signals,
            receiver: Mutex::new(Some(receiver)),
            sign_in_cancel: Mutex::new(None),
        }
    }

    /// Asks the engine to sync now (dropped if a sync is already queued).
    pub fn signal(&self, s: Signal) {
        let _ = self.signals.try_send(s);
    }
}

/// Engine reports as window events.
struct TauriSink(AppHandle);

impl SyncSink for TauriSink {
    /// `sync://progress {pushed, total}`.
    fn progress(&self, pushed: usize, total: usize) {
        let _ = self.0.emit(
            "sync://progress",
            serde_json::json!({ "pushed": pushed, "total": total }),
        );
    }
    /// `sync://warning "clock_skew"`.
    fn warning(&self, w: Warning) {
        let Warning::ClockSkew = w;
        let _ = self.0.emit("sync://warning", "clock_skew");
    }
    /// `sync://error {code, message}`.
    fn error(&self, e: &SyncError) {
        let _ = self.0.emit("sync://error", ApiError::from_sync(e));
    }
    /// `sync://changed`: remote changes were applied.
    fn changed(&self) {
        let _ = self.0.emit("sync://changed", ());
    }
    /// `sync://synced`: a cycle finished without errors.
    fn synced(&self) {
        let _ = self.0.emit("sync://synced", ());
    }
}

/// Starts the engine and the live pings in the background. Called once from setup.
pub fn start(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Ok(ready) = &state.0 else { return };
    let Some(parts) = &ready.sync else { return };
    let Some(mut rx) = parts
        .receiver
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .take()
    else {
        return;
    };
    let engine = Engine::new(
        ready.db.clone(),
        ready.data_dir.clone(),
        parts.transport.clone(),
        parts.keys.clone(),
        Arc::new(TauriSink(app.clone())),
    );
    let (cfg, tokens) = (parts.auth.config().clone(), parts.auth.clone());
    let tx = parts.signals.clone();
    tauri::async_runtime::spawn(async move {
        let mut pings = realtime(&cfg, tokens as Arc<dyn TokenSource>);
        while pings.recv().await.is_some() {
            let _ = tx.try_send(Signal::RealtimePing);
        }
    });
    parts.signal(Signal::Start);
    let app = app.clone();
    let devices = parts.devices.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            // A device set up before writes were bound to devices enrolls
            // first; offline, the engine's own calls fail and report it.
            let _ = devices.ensure_enrolled().await;
            match engine.run(&mut rx).await {
                Ok(()) => return,
                // Wiped, removed or without Pro (already reported), or the account was
                // deleted (forgotten here, then reported): wait until the
                // user starts again, recovers, rejoins or signs in.
                Err(e) => {
                    if matches!(e, SyncError::AccountDeleted) {
                        let state = app.state::<AppState>();
                        if let Ok(ready) = &state.0
                            && let Some(p) = &ready.sync
                            && let Err(err) = forget_account_locally(p).await
                        {
                            eprintln!("forgetting the deleted account failed: {err}");
                        }
                        TauriSink(app.clone()).error(&e);
                    }
                    loop {
                        match rx.recv().await {
                            None => return,
                            Some(Signal::Start) => break,
                            Some(_) => {}
                        }
                    }
                }
            }
        }
    });
}

/// What the sync settings show.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    /// This build has a sync server configured (`sync.toml`).
    pub configured: bool,
    #[serde(flatten)]
    pub auth: AuthStatus,
    /// This device holds sync keys.
    pub device_ready: bool,
    /// Signed in and not set up here: whether the account already syncs
    /// elsewhere (join or recover) or not (set up as the first device).
    pub account_has_data: Option<bool>,
    /// The sync server's base URL (the sign-in screen links to its
    /// `/privacy`); `None` when sync isn't configured.
    pub sync_url: Option<String>,
}

/// The sync parts, or `sync.disabled` when this build has no sync config.
fn parts<'a>(state: &'a State<'_, AppState>) -> Result<&'a SyncParts, ApiError> {
    Ok(state
        .ready()?
        .sync
        .as_ref()
        .ok_or(SyncError::NotConfigured)?)
}

/// The device flows.
fn devices(state: &State<'_, AppState>) -> Result<Arc<Devices>, ApiError> {
    Ok(parts(state)?.devices.clone())
}

/// Forgets the Nexum account on this computer: the sync keys, queue and
/// cursor, the account binding, the tokens and the synced profile picture.
/// Projects, sessions and other local data stay. Used after the account was
/// deleted, here or from another computer.
pub async fn forget_account_locally(p: &SyncParts) -> Result<(), SyncError> {
    // Keys before the binding: a binding that outlives its keys would let
    // them pass the next sign-in's account check.
    p.devices.forget()?;
    p.db.with(|c| c.execute("DELETE FROM sync_state WHERE key = 'account'", []))?;
    p.auth.sign_out().await?;
    crate::profile::clear_synced(&p.data_dir);
    Ok(())
}

/// Deletes the Nexum account on the server, then forgets it here. A server
/// error changes nothing locally.
pub async fn delete_account(p: &SyncParts) -> Result<(), SyncError> {
    match p.transport.account_delete().await {
        // Already deleted (from another computer): finish the local part.
        Ok(()) | Err(SyncError::AccountDeleted) => forget_account_locally(p).await,
        Err(e) => Err(e),
    }
}

/// Ties this device's sync keys to the account signing in (`sub`; `None`
/// from older servers skips the check). Keys of another or an unknown account
/// are dropped first, so they never encrypt into this one. Runs before the
/// new tokens are stored (`AppAuth::exchange`).
pub fn bind_signed_in(p: &SyncParts, sub: Option<&str>) -> Result<(), SyncError> {
    let Some(sub) = sub else { return Ok(()) };
    if bind_account(&p.db, sub)? {
        p.devices.forget()?;
        bind_account(&p.db, sub)?;
    }
    Ok(())
}

/// Passes `r` on; when the server says the account was deleted, forgets it
/// here first, so the frontend's next status read shows signed out.
async fn checked<T>(p: &SyncParts, r: Result<T, SyncError>) -> Result<T, ApiError> {
    if matches!(r, Err(SyncError::AccountDeleted))
        && let Err(e) = forget_account_locally(p).await
    {
        eprintln!("forgetting the deleted account failed: {e}");
    }
    Ok(r?)
}

/// Signs in through the system browser and waits for the redirect (up to
/// 10 minutes). The four texts are the translated result pages the browser
/// lands on; the page waits for the token exchange, then shows approved or
/// refused. `provider` skips the login page's chooser.
#[tauri::command]
pub async fn sync_sign_in(
    app: AppHandle,
    state: State<'_, AppState>,
    provider: Option<Provider>,
    approved_text: String,
    close_text: String,
    refused_text: String,
    retry_text: String,
) -> Result<SyncStatus, ApiError> {
    let auth = parts(&state)?.auth.clone();
    let (verifier, challenge) = pkce();
    let st = random_state();
    let (addr, rx) = listen_once(
        REDIRECT_PORTS,
        ResultTexts {
            approved: approved_text,
            close: close_text,
            refused: refused_text,
            retry: retry_text,
        },
    )
    .await?;
    let url = sign_in_url(auth.config(), &challenge, &st, addr.port(), provider);
    // A newer sign-in replaces the stored sender; the old one is dropped,
    // which `await_callback` does not treat as a cancel.
    let (cancel_tx, cancel_rx) = oneshot::channel();
    *parts(&state)?
        .sign_in_cancel
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(cancel_tx);
    let waited = match app.opener().open_url(url.as_str(), None::<&str>) {
        Ok(()) => await_callback(rx, cancel_rx).await,
        Err(e) => Err(SyncError::SignInFailed(e.to_string())),
    };
    // Finished either way: clear our own sender only (our receiver is gone by
    // now); a newer sign-in may have replaced it and must stay cancellable.
    clear_if_closed(
        &mut parts(&state)?
            .sign_in_cancel
            .lock()
            .unwrap_or_else(|e| e.into_inner()),
    );
    let (cb, answer) = waited?;
    // The browser's page waits for this verdict; a failure anywhere says "refused".
    let p = parts(&state)?;
    let exchanged = match cb.code_for(&st) {
        Ok(code) => {
            auth.exchange(&code, &verifier, addr.port(), |sub| bind_signed_in(p, sub))
                .await
        }
        Err(e) => Err(e),
    };
    let _ = answer.send(exchanged.is_ok());
    exchanged?;
    after_sign_in(state).await
}

/// After either sign-in: saves the account's picture and starts syncing.
async fn after_sign_in(state: State<'_, AppState>) -> Result<SyncStatus, ApiError> {
    let auth = parts(&state)?.auth.clone();
    // Best effort: a picture that can't be fetched never fails sign-in.
    if let Ok(Some(id)) = auth.identity().await
        && let Some(url) = id.picture
    {
        match crate::profile::fetch_picture(&url).await {
            Ok(bytes) => {
                let _ = crate::profile::store_synced(&state.ready()?.data_dir, &bytes);
            }
            Err(e) => eprintln!("profile picture not saved: {e}"),
        }
    }
    parts(&state)?.signal(Signal::Start);
    sync_status(state).await
}

/// Emails a 6-digit sign-in code to `email`, in `lang` (`en` or `es`).
#[tauri::command]
pub async fn sync_email_send(
    state: State<'_, AppState>,
    email: String,
    lang: String,
) -> Result<(), ApiError> {
    let auth = parts(&state)?.auth.clone();
    Ok(auth.send_email_code(email.trim(), &lang).await?)
}

/// Signs in with the code emailed by `sync_email_send`, without a browser.
#[tauri::command]
pub async fn sync_email_sign_in(
    state: State<'_, AppState>,
    email: String,
    code: String,
) -> Result<SyncStatus, ApiError> {
    let auth = parts(&state)?.auth.clone();
    let p = parts(&state)?;
    auth.sign_in_with_email_code(email.trim(), code.trim(), |sub| bind_signed_in(p, sub))
        .await?;
    after_sign_in(state).await
}

/// Cancels the sign-in that is waiting for the browser. Does nothing when
/// none is.
#[tauri::command]
pub fn sync_sign_in_cancel(state: State<'_, AppState>) -> Result<(), ApiError> {
    let tx = parts(&state)?
        .sign_in_cancel
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take();
    if let Some(tx) = tx {
        let _ = tx.send(());
    }
    Ok(())
}

/// Signs out of the Nexum account. Local data and device keys stay.
#[tauri::command]
pub async fn sync_sign_out(state: State<'_, AppState>) -> Result<(), ApiError> {
    let ready = state.ready()?;
    if let Some(p) = &ready.sync {
        p.auth.sign_out().await?;
    }
    crate::profile::clear_synced(&ready.data_dir);
    Ok(())
}

/// Deletes the Nexum account (server data and sign-in), then forgets it on
/// this computer. Phone control is turned off first, while the token still
/// works, so the relay forgets this device's channel (best effort).
#[tauri::command]
pub async fn sync_delete_account(
    state: State<'_, AppState>,
    control: State<'_, PhoneControl>,
) -> Result<(), ApiError> {
    let p = parts(&state)?;
    let _ = crate::relay::commands::phone_disable(state.clone(), control).await;
    Ok(delete_account(p).await?)
}

/// Whether sync is configured, signed in and set up here.
#[tauri::command]
pub async fn sync_status(state: State<'_, AppState>) -> Result<SyncStatus, ApiError> {
    let Some(p) = &state.ready()?.sync else {
        return Ok(SyncStatus {
            configured: false,
            auth: AuthStatus {
                signed_in: false,
                email: None,
                enabled: false,
            },
            device_ready: false,
            account_has_data: None,
            sync_url: None,
        });
    };
    Ok(sync_status_of(p).await?)
}

/// The status, after acting on a refusal: a deleted account is forgotten
/// here, and a refused refresh has already dropped the tokens (the keys stay:
/// it is a sign-out, not a deletion). In both cases the second read is local
/// and signed out, so the sign-in screen shows. A server 401 with the tokens
/// still stored re-asks the server, and its error is passed on.
pub async fn sync_status_of(p: &SyncParts) -> Result<SyncStatus, SyncError> {
    match status_of(p).await {
        Err(SyncError::AccountDeleted) => {
            forget_account_locally(p).await?;
            status_of(p).await
        }
        Err(SyncError::Unauthorized) => status_of(p).await,
        r => r,
    }
}

/// How long the status waits to learn whether the account has data.
const STATUS_CHECK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

/// The status of a configured build. Whether the account has data is best
/// effort: offline, slow or a server failure leaves it `None`, so the app starts
/// without the server; a refusal (signed out, account deleted) is an error.
pub async fn status_of(p: &SyncParts) -> Result<SyncStatus, SyncError> {
    let auth = p.auth.status().await?;
    let device_ready = p.keys.read().unwrap_or_else(|e| e.into_inner()).is_some();
    let account_has_data = if auth.enabled && !device_ready {
        // Bounded: the window waits for this answer, and a hanging network
        // would otherwise hold it for the refresh's and the call's timeouts.
        // Spawned, so the deadline only stops the waiting: a token refresh in
        // flight must still save the rotated tokens, or the next refresh is
        // refused. A late answer is dropped.
        let transport = p.transport.clone();
        let call = tokio::spawn(async move { transport.trust_get().await });
        match tokio::time::timeout(STATUS_CHECK_TIMEOUT, call).await {
            Ok(Ok(Ok(list))) => Some(list.is_some()),
            Err(_) | Ok(Err(_)) | Ok(Ok(Err(SyncError::Network(_) | SyncError::Server(_)))) => None,
            Ok(Ok(Err(e))) => return Err(e),
        }
    } else {
        None
    };
    Ok(SyncStatus {
        configured: true,
        auth,
        device_ready,
        account_has_data,
        sync_url: Some(p.auth.config().base().to_string()),
    })
}

/// Runs a device flow, then asks the engine to sync.
async fn then_sync<T>(
    state: &State<'_, AppState>,
    f: impl std::future::Future<Output = Result<T, SyncError>>,
) -> Result<T, ApiError> {
    let p = parts(state)?;
    let v = checked(p, f.await).await?;
    p.signal(Signal::Start);
    Ok(v)
}

/// First device: returns the recovery key text, shown once.
#[tauri::command]
pub async fn sync_setup(state: State<'_, AppState>) -> Result<String, ApiError> {
    let p = parts(&state)?;
    checked(p, p.devices.setup().await).await
}

/// The user typed the recovery key's last group back; sync starts.
#[tauri::command]
pub async fn sync_setup_confirm(
    state: State<'_, AppState>,
    last_group: String,
) -> Result<(), ApiError> {
    devices(&state)?.setup_confirm(&last_group)?;
    parts(&state)?.signal(Signal::Start);
    Ok(())
}

/// Posts this device as waiting to join.
#[tauri::command]
pub async fn sync_join_request(state: State<'_, AppState>) -> Result<(), ApiError> {
    let p = parts(&state)?;
    checked(p, p.devices.join_request().await).await
}

/// Where the join stands, with the code once an existing device answered.
#[tauri::command]
pub async fn sync_join_poll(state: State<'_, AppState>) -> Result<JoinState, ApiError> {
    let p = parts(&state)?;
    checked(p, p.devices.join_poll().await).await
}

/// Completes an approved join (the user confirmed the codes matched).
#[tauri::command]
pub async fn sync_join_finish(state: State<'_, AppState>) -> Result<(), ApiError> {
    let d = devices(&state)?;
    then_sync(&state, d.join_finish()).await
}

/// Devices waiting for this device's approval.
#[tauri::command]
pub async fn sync_pending(state: State<'_, AppState>) -> Result<Vec<Pending>, ApiError> {
    let p = parts(&state)?;
    checked(p, p.devices.pending().await).await
}

/// Approves a waiting device after the user compared the codes.
#[tauri::command]
pub async fn sync_approve(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    let p = parts(&state)?;
    checked(p, p.devices.approve(id).await).await
}

/// Rejects a waiting device.
#[tauri::command]
pub async fn sync_reject(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    let p = parts(&state)?;
    checked(p, p.devices.reject(id).await).await
}

/// Joins with the recovery key.
#[tauri::command]
pub async fn sync_recover(state: State<'_, AppState>, text: String) -> Result<(), ApiError> {
    let d = devices(&state)?;
    then_sync(&state, d.recover(&text)).await
}

/// Claims queued prompt `id` so exactly one device sends it. When sync is
/// off or not set up here there is no server to ask: only items queued on
/// this device may then be sent, since the device that queued another one
/// may send it too.
#[tauri::command]
pub async fn queue_claim(state: State<'_, AppState>, id: Uuid) -> Result<bool, ApiError> {
    let ready = state.ready()?;
    let local = || crate::queue::queued_here(&ready.db, id);
    let Some(p) = &ready.sync else {
        return Ok(local()?);
    };
    let me = p
        .keys
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .map(|k| k.device_id);
    let on = ready.db.with(super::outbox::is_enabled)?;
    match me {
        Some(me) if on => checked(p, p.transport.queue_claim(id, me).await).await,
        _ => Ok(local()?),
    }
}

/// The trusted devices.
#[tauri::command]
pub async fn sync_devices(state: State<'_, AppState>) -> Result<Vec<DeviceInfo>, ApiError> {
    let p = parts(&state)?;
    let mut list = checked(p, p.devices.list().await).await?;
    let mut names = super::names::all(&p.db)?;
    for d in &mut list {
        d.name = names.remove(&d.id);
    }
    Ok(list)
}

/// Names device `id` (an empty name clears it); the name syncs, sealed, to
/// every computer.
#[tauri::command]
pub async fn sync_rename_device(
    state: State<'_, AppState>,
    id: Uuid,
    name: String,
) -> Result<(), ApiError> {
    let p = parts(&state)?;
    super::names::rename(&p.db, id, &name)?;
    p.signal(Signal::LocalChange);
    Ok(())
}

/// Removes a device and rotates the sync key.
#[tauri::command]
pub async fn sync_remove_device(state: State<'_, AppState>, id: Uuid) -> Result<(), ApiError> {
    let d = devices(&state)?;
    then_sync(&state, d.remove(id)).await
}

/// Deletes all synced data on the server. Local data stays.
#[tauri::command]
pub async fn sync_wipe(state: State<'_, AppState>) -> Result<(), ApiError> {
    let p = parts(&state)?;
    checked(p, p.devices.wipe().await).await
}

/// After a wipe elsewhere: sets up again; returns the new recovery key text.
#[tauri::command]
pub async fn sync_start_again(state: State<'_, AppState>) -> Result<String, ApiError> {
    let d = devices(&state)?;
    then_sync(&state, d.start_again()).await
}

/// Likely duplicates between this device's data and the synced data.
#[tauri::command]
pub async fn sync_merge_candidates(state: State<'_, AppState>) -> Result<Vec<MergePair>, ApiError> {
    Ok(state.ready()?.db.with(merge::candidates)?)
}

/// Merges the picked pairs (possibly none) and queues this device's data.
#[tauri::command]
pub async fn sync_merge(state: State<'_, AppState>, picks: Vec<MergePair>) -> Result<(), ApiError> {
    merge::merge(&state.ready()?.db, &picks)?;
    parts(&state)?.signal(Signal::Start);
    Ok(())
}

/// Opens an https link from the server in the default browser.
fn open_in_browser(app: &AppHandle, url: &str) -> Result<(), ApiError> {
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| SyncError::Server(format!("could not open the browser: {e}")).into())
}

/// The signed-in user's Nexum Pro plan.
#[tauri::command]
pub async fn sync_plan(state: State<'_, AppState>) -> Result<billing::Plan, ApiError> {
    Ok(billing::plan(&parts(&state)?.auth).await?)
}

/// The label of the small checkout window.
const CHECKOUT_WINDOW: &str = "checkout";

/// Opens Stripe's checkout for `plan` (`monthly` or `yearly`) in a small
/// Nexum window. It shows a page from the sync server and has no
/// capabilities (only the `main` webview has any, and remote pages get no
/// IPC), so Stripe's script there can't call Nexum's commands.
#[tauri::command]
pub async fn sync_checkout(
    app: AppHandle,
    state: State<'_, AppState>,
    plan: String,
) -> Result<(), ApiError> {
    let url = billing::checkout_url(&parts(&state)?.auth, &plan).await?;
    let url: tauri::Url = url
        .parse()
        .map_err(|e| SyncError::Server(format!("bad checkout link: {e}")))?;
    let fail = |e: tauri::Error| ApiError::from(SyncError::Server(format!("checkout window: {e}")));
    if let Some(old) = app.get_webview_window(CHECKOUT_WINDOW) {
        old.close().map_err(fail)?;
    }
    tauri::WebviewWindowBuilder::new(&app, CHECKOUT_WINDOW, tauri::WebviewUrl::External(url))
        .title("Nexum Pro")
        .inner_size(520.0, 760.0)
        .min_inner_size(400.0, 560.0)
        // Stripe's pages and bank checks are all https; nothing else may load here.
        .on_navigation(|u| u.scheme() == "https")
        .build()
        .map_err(fail)?;
    Ok(())
}

/// Closes the checkout window, if open (after the upgrade, or on Cancel).
#[tauri::command]
pub fn sync_checkout_close(app: AppHandle) {
    if let Some(w) = app.get_webview_window(CHECKOUT_WINDOW) {
        let _ = w.close();
    }
}

/// Opens the subscription's management page (change plan, cancel) in the browser.
#[tauri::command]
pub async fn sync_billing_portal(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    let url = billing::portal_url(&parts(&state)?.auth).await?;
    open_in_browser(&app, &url)
}

/// After the plan turned Pro: starts the sync loop again (it stops on a 402).
#[tauri::command]
pub fn sync_resume(state: State<'_, AppState>) -> Result<(), ApiError> {
    parts(&state)?.signal(Signal::Start);
    Ok(())
}
