//! Tauri commands of the plugin marketplace: thin wrappers that look up the
//! account and its CLI and call `market::service`. The frontend sends
//! account ids, item ids and actions, never a filesystem path.

use crate::accounts::Account;
use crate::adapters::ClientKind;
use crate::adapters::discovery::find_cli;
use crate::adapters::pty::PtyService;
use crate::commands::{
    ApiError, AppState, PtyMessage, Ready, account, default_shell, home_dir, open_pty,
};
use crate::market::catalog::HttpFetcher;
use crate::market::runner::for_each;
use crate::market::service::{self, Ctx, Details, ItemsPage, MarketState, TerminalAction};
use crate::market::synced::{self, SyncedPlugin};
use crate::market::{Action, MarketError, Marketplace, RunResult, Section, View, opencode};
use std::path::Path;
use std::sync::OnceLock;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

/// The one HTTP client for the public catalogs.
fn fetcher() -> Result<&'static HttpFetcher, ApiError> {
    static FETCHER: OnceLock<HttpFetcher> = OnceLock::new();
    if let Some(f) = FETCHER.get() {
        return Ok(f);
    }
    let f = HttpFetcher::new().map_err(|e| ApiError::from(MarketError::Catalog(e)))?;
    Ok(FETCHER.get_or_init(|| f))
}

/// The context for `account`: its CLI (if installed), the database and
/// folders, the catalog fetcher.
fn ctx<'a>(r: &'a Ready, account: &'a Account, home: &'a Path) -> Result<Ctx<'a>, ApiError> {
    Ok(Ctx {
        account,
        cli: find_cli(account.client, None),
        db: &r.db,
        data_dir: &r.data_dir,
        home,
        fetcher: fetcher()?,
        now: chrono::Utc::now(),
        extra_env: vec![],
    })
}

/// One page of an account's marketplace.
#[tauri::command]
pub async fn market_items(
    state: State<'_, AppState>,
    market: State<'_, MarketState>,
    account_id: Uuid,
    view: View,
    section: Section,
    search: String,
    refresh: bool,
) -> Result<ItemsPage, ApiError> {
    let r = state.ready()?;
    let (a, home) = (account(r, account_id)?, home_dir());
    let page = service::items(
        &ctx(r, &a, &home)?,
        &market,
        view,
        section,
        &search,
        refresh,
    )
    .await?;
    // The full Installed list is what plugin sync records (a no-op while it's off).
    if matches!(view, View::Installed) && matches!(section, Section::All) && search.is_empty() {
        let here: Vec<SyncedPlugin> = page
            .items
            .iter()
            .filter(|i| i.installed)
            .map(|i| SyncedPlugin {
                item_id: synced_key(a.client, i),
                name: i.name.clone(),
            })
            .collect();
        synced::remember(&r.db, a.client, &here)?;
    }
    Ok(page)
}

/// What plugin sync stores an item by: Gemini installs by URL, the rest by id.
fn synced_key(client: ClientKind, item: &crate::market::Item) -> String {
    match (client, &item.url) {
        (ClientKind::Gemini, Some(url)) => url.clone(),
        _ => item.id.clone(),
    }
}

/// Whether plugin sync is on.
#[tauri::command]
pub fn market_sync_get(state: State<'_, AppState>) -> Result<bool, ApiError> {
    Ok(synced::is_on(&state.ready()?.db)?)
}

/// Turns plugin sync on or off.
#[tauri::command]
pub fn market_sync_set(state: State<'_, AppState>, on: bool) -> Result<(), ApiError> {
    Ok(synced::set_on(&state.ready()?.db, on)?)
}

/// The plugins recorded for `client` on any of the user's computers.
#[tauri::command]
pub fn market_synced(
    state: State<'_, AppState>,
    client: ClientKind,
) -> Result<Vec<SyncedPlugin>, ApiError> {
    Ok(synced::list(&state.ready()?.db, client)?)
}

/// What the detail panel shows about `id`.
#[tauri::command]
pub async fn market_details(
    state: State<'_, AppState>,
    market: State<'_, MarketState>,
    account_id: Uuid,
    id: String,
) -> Result<Details, ApiError> {
    let r = state.ready()?;
    let (a, home) = (account(r, account_id)?, home_dir());
    Ok(service::details(&ctx(r, &a, &home)?, &market, &id).await?)
}

/// The marketplaces configured in Claude Code or Codex.
#[tauri::command]
pub async fn market_marketplaces(
    state: State<'_, AppState>,
    account_id: Uuid,
) -> Result<Vec<Marketplace>, ApiError> {
    let r = state.ready()?;
    let (a, home) = (account(r, account_id)?, home_dir());
    Ok(service::marketplaces(&ctx(r, &a, &home)?).await?)
}

/// Runs `action` once per account (one provider only), one after another,
/// and reports each account's result.
#[tauri::command]
pub async fn market_run(
    state: State<'_, AppState>,
    market: State<'_, MarketState>,
    account_ids: Vec<Uuid>,
    action: Action,
) -> Result<Vec<RunResult>, ApiError> {
    let r = state.ready()?;
    let accounts = account_ids
        .iter()
        .map(|id| account(r, *id))
        .collect::<Result<Vec<_>, _>>()?;
    service::same_client(&accounts)?;
    let home = home_dir();
    let fetcher = fetcher()?;
    let results = for_each(&accounts, |a| {
        let (a, action, home) = (a.clone(), &action, &home);
        async move {
            let ctx = Ctx {
                account: &a,
                cli: find_cli(a.client, None),
                db: &r.db,
                data_dir: &r.data_dir,
                home,
                fetcher,
                now: chrono::Utc::now(),
                extra_env: vec![],
            };
            service::run(&ctx, action).await
        }
    })
    .await;
    for a in &accounts {
        market.invalidate(a.id);
    }
    // A removal the user made here is forgotten on every computer.
    let removed = match &action {
        Action::Uninstall { id } => Some(id),
        Action::ConnectorRemove { name } => Some(name),
        _ => None,
    };
    if let (Some(key), Some(a)) = (removed, accounts.first())
        && results.iter().any(|r| r.ok)
    {
        synced::forget(&r.db, a.client, key)?;
    }
    Ok(results)
}

/// Starts a terminal run for what needs the user's own input; returns the
/// PTY id. Text to type (a shell's `<cli> mcp add `) is written without
/// pressing Enter.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri injects the three states
pub fn market_terminal(
    state: State<'_, AppState>,
    market: State<'_, MarketState>,
    pty: State<'_, PtyService>,
    account_id: Uuid,
    action: TerminalAction,
    cols: u16,
    rows: u16,
    on_output: Channel<PtyMessage>,
) -> Result<String, ApiError> {
    let r = state.ready()?;
    let (a, home) = (account(r, account_id)?, home_dir());
    let t = service::terminal_spec(&ctx(r, &a, &home)?, &action, &default_shell())?;
    // An install or setup changes what the account has.
    market.invalidate(a.id);
    let id = open_pty(
        &pty,
        &t.spec.program,
        &t.spec.args,
        &t.spec.env,
        &home,
        cols,
        rows,
        on_output,
        None,
    )?;
    if let Some(text) = t.prefill {
        pty.write(&id, text.as_bytes())?;
    }
    Ok(id)
}

/// Opens a standalone skill's folder in the file manager.
#[tauri::command]
pub fn market_open_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: Uuid,
    id: String,
) -> Result<(), ApiError> {
    let r = state.ready()?;
    let (a, home) = (account(r, account_id)?, home_dir());
    let dir = service::skill_folder(&ctx(r, &a, &home)?, &id)?;
    open_path(&app, &dir)
}

/// Opens the account's OpenCode config file in the user's editor, to remove
/// a plugin there. Nexum itself never opens or reads it.
#[tauri::command]
pub fn market_open_opencode_config(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: Uuid,
) -> Result<(), ApiError> {
    let r = state.ready()?;
    let a = account(r, account_id)?;
    open_path(&app, &opencode::config_file(&a.to_ref(), &home_dir()))
}

/// Forgets Nexum's record of an OpenCode plugin the user removed.
#[tauri::command]
pub fn market_forget(
    state: State<'_, AppState>,
    market: State<'_, MarketState>,
    account_id: Uuid,
    package: String,
) -> Result<(), ApiError> {
    let r = state.ready()?;
    opencode::forget(&r.db, account_id, &package)?;
    market.invalidate(account_id);
    Ok(())
}

/// Opens `path` with the system's default app.
fn open_path(app: &AppHandle, path: &Path) -> Result<(), ApiError> {
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| MarketError::Cli(e.to_string()).into())
}
