//! The marketplace per provider: which CLI command or catalog gives each
//! list, how installed state is merged into Discover, and which commands an
//! action or a terminal run uses. The Tauri commands (`market_commands.rs`)
//! are thin wrappers around this.

use super::catalog::{self, CatalogId, CatalogInfo, Fetcher};
use super::runner::{CHANGE_TIMEOUT, INSTALL_TIMEOUT, LIST_TIMEOUT, run_cli, validate_id};
use super::{
    Action, InstallFlow, Item, MarketError, Marketplace, Section, Verb, View, claude, codex,
    filter, gemini, opencode, skills,
};
use crate::accounts::Account;
use crate::accounts::claude::LaunchSpec;
use crate::adapters::ClientKind;
use crate::adapters::discovery::{account_env, binary_name};
use crate::storage::Db;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use uuid::Uuid;

/// Rows sent to the frontend at most; the rest are counted in `total`.
pub const PAGE_LIMIT: usize = 200;
/// How long an account's installed list is reused before asking the CLI.
const INSTALLED_TTL: Duration = Duration::from_secs(30);

/// One page of a marketplace list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemsPage {
    pub items: Vec<Item>,
    pub total: usize,
    /// Where a public catalog came from (Gemini, OpenCode Discover).
    pub catalog: Option<CatalogInfo>,
    /// The provider's CLI isn't installed (Discover still shows a catalog).
    pub cli_missing: bool,
}

/// What the detail panel shows about one item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    pub item: Item,
    pub install_flow: InstallFlow,
}

/// A run in the built-in terminal, for what needs the user's own input.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerminalAction {
    /// A Gemini install, where Gemini asks its own questions.
    Install { id: String },
    /// The CLI's configure command for a plugin's options and secrets.
    Setup { id: String },
    /// A shell with `<cli> mcp add ` typed but not run.
    AddConnector,
}

/// What `market_terminal` starts: the program, and text typed into it
/// without pressing Enter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalSpec {
    pub spec: LaunchSpec,
    pub prefill: Option<String>,
}

/// Backend state the marketplace keeps between calls.
#[derive(Default)]
pub struct MarketState {
    /// Each account's installed plugins, with when they were read.
    installed: Mutex<HashMap<Uuid, (Instant, Vec<Item>)>>,
}

impl MarketState {
    /// Forgets `account`'s installed list (after a change).
    pub fn invalidate(&self, account: Uuid) {
        self.installed.lock().unwrap().remove(&account);
    }
}

/// Everything a marketplace call works with.
pub struct Ctx<'a> {
    pub account: &'a Account,
    /// The provider's CLI, `None` when it isn't installed.
    pub cli: Option<PathBuf>,
    pub db: &'a Db,
    pub data_dir: &'a Path,
    pub home: &'a Path,
    pub fetcher: &'a dyn Fetcher,
    pub now: DateTime<Utc>,
    /// Extra environment for the CLI (tests).
    pub extra_env: Vec<(OsString, OsString)>,
}

impl Ctx<'_> {
    /// The CLI, or `cli.missing`.
    fn cli(&self) -> Result<&Path, MarketError> {
        self.cli.as_deref().ok_or(MarketError::Adapter(
            crate::adapters::AdapterError::CliNotFound(self.account.client),
        ))
    }

    /// Runs the CLI with `args` (strings) for this account.
    async fn run(&self, args: &[&str], timeout: Duration) -> Result<String, MarketError> {
        let args: Vec<OsString> = args.iter().map(OsString::from).collect();
        self.run_os(&args, timeout).await
    }

    /// Runs the CLI with `args` for this account.
    async fn run_os(&self, args: &[OsString], timeout: Duration) -> Result<String, MarketError> {
        let cli = self.cli()?;
        run_cli(
            self.account.client,
            cli,
            &self.account.to_ref(),
            args,
            timeout,
            &self.extra_env,
        )
        .await
    }
}

/// Checks that every account belongs to one provider and returns it.
pub fn same_client(accounts: &[Account]) -> Result<ClientKind, MarketError> {
    let first = accounts.first().ok_or(MarketError::MixedProviders)?.client;
    if accounts.iter().any(|a| a.client != first) {
        return Err(MarketError::MixedProviders);
    }
    Ok(first)
}

/// How an install of this provider asks for consent.
pub fn install_flow(client: ClientKind) -> InstallFlow {
    match client {
        ClientKind::Claude => InstallFlow::Direct,
        ClientKind::Codex => codex::install_flow(),
        ClientKind::Gemini => gemini::install_flow(),
        ClientKind::OpenCode => opencode::install_flow(),
    }
}

/// The account's installed plugins (cached for `INSTALLED_TTL` unless
/// `refresh`). Claude plugins also get their hooks, skills and connector
/// flags from `plugin details`, asked for all of them at once.
async fn installed(
    ctx: &Ctx<'_>,
    state: &MarketState,
    refresh: bool,
) -> Result<Vec<Item>, MarketError> {
    let id = ctx.account.id;
    if !refresh
        && let Some((at, items)) = state.installed.lock().unwrap().get(&id)
        && at.elapsed() < INSTALLED_TTL
    {
        return Ok(items.clone());
    }
    let items = match ctx.account.client {
        ClientKind::Claude => {
            let mut items = claude::parse_installed(
                &ctx.run(&["plugin", "list", "--json"], LIST_TIMEOUT).await?,
            )?;
            let mut set = tokio::task::JoinSet::new();
            for (i, item) in items.iter().enumerate() {
                let (cli, account, env) = (
                    ctx.cli()?.to_path_buf(),
                    ctx.account.to_ref(),
                    ctx.extra_env.clone(),
                );
                let args: Vec<OsString> = ["plugin", "details", item.id.as_str()]
                    .iter()
                    .map(OsString::from)
                    .collect();
                set.spawn(async move {
                    let out = run_cli(
                        ClientKind::Claude,
                        &cli,
                        &account,
                        &args,
                        LIST_TIMEOUT,
                        &env,
                    )
                    .await;
                    (i, out.map(|t| claude::parse_details(&t)))
                });
            }
            while let Some(Ok((i, inv))) = set.join_next().await {
                // A plugin whose details fail still shows, without flags.
                if let Ok(inv) = inv {
                    items[i].hooks = inv.hooks;
                    items[i].kinds.skill = inv.skill;
                    items[i].kinds.connector = inv.connector;
                }
            }
            items
        }
        ClientKind::Codex => {
            codex::parse_list(&ctx.run(&["plugin", "list", "--json"], LIST_TIMEOUT).await?)?
                .into_iter()
                .filter(|i| i.installed)
                .collect()
        }
        ClientKind::Gemini => gemini::parse_installed(
            &ctx.run(&["extensions", "list", "-o", "json"], LIST_TIMEOUT)
                .await?,
        )?,
        ClientKind::OpenCode => {
            opencode::installed_items(ctx.db, id).map_err(|e| MarketError::Cli(e.to_string()))?
        }
    };
    state
        .installed
        .lock()
        .unwrap()
        .insert(id, (Instant::now(), items.clone()));
    Ok(items)
}

/// What the provider offers, and the catalog it came from (if public).
async fn available(
    ctx: &Ctx<'_>,
    refresh: bool,
) -> Result<(Vec<Item>, Option<CatalogInfo>), MarketError> {
    match ctx.account.client {
        ClientKind::Claude => Ok((
            claude::parse_available(
                &ctx.run(&["plugin", "list", "--available", "--json"], LIST_TIMEOUT)
                    .await?,
            )?,
            None,
        )),
        ClientKind::Codex => Ok((
            codex::parse_list(
                &ctx.run(&["plugin", "list", "--json", "--available"], LIST_TIMEOUT)
                    .await?,
            )?,
            None,
        )),
        ClientKind::Gemini | ClientKind::OpenCode => {
            let id = if ctx.account.client == ClientKind::Gemini {
                CatalogId::Gemini
            } else {
                CatalogId::Npm
            };
            let (items, info) =
                catalog::load(id, ctx.data_dir, ctx.fetcher, refresh, ctx.now).await?;
            Ok((items, Some(info)))
        }
    }
}

/// The key that matches a catalog row with an installed one.
fn match_key(client: ClientKind, item: &Item, installed: bool) -> String {
    match client {
        // Gallery rows are keyed by URL; installed ones keep it in `url`.
        ClientKind::Gemini if installed => {
            gemini::normalize_source(item.url.as_deref().unwrap_or_default())
        }
        ClientKind::Gemini => gemini::normalize_source(&item.id),
        _ => item.id.clone(),
    }
}

/// Marks Discover rows the account has: the installed row (its id, state
/// and buttons) with the catalog's description and popularity.
fn merge(client: ClientKind, discover: Vec<Item>, installed: &[Item]) -> Vec<Item> {
    let by_key: HashMap<String, &Item> = installed
        .iter()
        .map(|i| (match_key(client, i, true), i))
        .collect();
    discover
        .into_iter()
        .map(|d| match by_key.get(&match_key(client, &d, false)) {
            Some(i) => Item {
                description: if i.description.is_empty() {
                    d.description
                } else {
                    i.description.clone()
                },
                popularity: d.popularity,
                author: d.author.or_else(|| i.author.clone()),
                updated: d.updated.or_else(|| i.updated.clone()),
                hooks: d.hooks || i.hooks,
                kinds: super::Kinds {
                    plugin: true,
                    skill: d.kinds.skill || i.kinds.skill,
                    connector: d.kinds.connector || i.kinds.connector,
                },
                ..(*i).clone()
            },
            None => d,
        })
        .collect()
}

/// The account's connectors (MCP servers), through `<cli> mcp list`.
async fn connectors(ctx: &Ctx<'_>) -> Result<Vec<Item>, MarketError> {
    Ok(match ctx.account.client {
        ClientKind::Claude => {
            claude::parse_connectors(&ctx.run(&["mcp", "list"], LIST_TIMEOUT).await?)
        }
        ClientKind::Codex => {
            codex::parse_connectors(&ctx.run(&["mcp", "list", "--json"], LIST_TIMEOUT).await?)?
        }
        ClientKind::Gemini => {
            gemini::parse_connectors(&ctx.run(&["mcp", "list"], LIST_TIMEOUT).await?)
        }
        ClientKind::OpenCode => {
            opencode::parse_connectors(&ctx.run(&["mcp", "list"], LIST_TIMEOUT).await?)
        }
    })
}

/// The account's skills: standalone folders, plus a Gemini extension's own.
async fn account_skills(ctx: &Ctx<'_>) -> Result<Vec<Item>, MarketError> {
    let mut items: Vec<Item> = skills::list(&ctx.account.to_ref(), ctx.home)
        .into_iter()
        .map(|s| s.item)
        .collect();
    if ctx.account.client == ClientKind::Gemini {
        items.extend(gemini::parse_skills(
            &ctx.run(&["extensions", "list", "-o", "json"], LIST_TIMEOUT)
                .await?,
        )?);
    }
    Ok(items)
}

/// One page of `view` / `section`, searched for `search`.
pub async fn items(
    ctx: &Ctx<'_>,
    state: &MarketState,
    view: View,
    section: Section,
    search: &str,
    refresh: bool,
) -> Result<ItemsPage, MarketError> {
    // OpenCode's Installed list is Nexum's own record: no CLI needed.
    let cli_missing = ctx.cli.is_none();
    let (list, catalog) = match view {
        View::Discover => {
            let (found, info) = available(ctx, refresh).await?;
            let list = if cli_missing && ctx.account.client != ClientKind::OpenCode {
                found
            } else {
                merge(
                    ctx.account.client,
                    found,
                    &installed(ctx, state, refresh).await?,
                )
            };
            (list, info)
        }
        View::Installed => {
            let mut list = Vec::new();
            if !cli_missing || ctx.account.client == ClientKind::OpenCode {
                list.extend(installed(ctx, state, refresh).await?);
            }
            // Skills and connectors only when shown: `mcp list` starts every server.
            if matches!(section, Section::All | Section::Skills) {
                if cli_missing {
                    list.extend(
                        skills::list(&ctx.account.to_ref(), ctx.home)
                            .into_iter()
                            .map(|s| s.item),
                    );
                } else {
                    list.extend(account_skills(ctx).await?);
                }
            }
            if matches!(section, Section::All | Section::Connectors) && !cli_missing {
                list.extend(connectors(ctx).await?);
            }
            (list, None)
        }
    };
    let (items, total) = filter::apply(list, section, search, PAGE_LIMIT);
    Ok(ItemsPage {
        items,
        total,
        catalog,
        cli_missing,
    })
}

/// The item `id` for the detail panel: from the installed list, else from
/// what the provider offers. A Claude plugin offers Set up only when it has
/// options (`plugin configure --json`).
pub async fn details(ctx: &Ctx<'_>, state: &MarketState, id: &str) -> Result<Details, MarketError> {
    let installed = installed(ctx, state, false).await?;
    let mut item = match installed.iter().find(|i| i.id == id) {
        Some(i) => i.clone(),
        None => {
            let (found, _) = available(ctx, false).await?;
            merge(ctx.account.client, found, &installed)
                .into_iter()
                .find(|i| i.id == id)
                .ok_or_else(|| MarketError::InvalidId(id.into()))?
        }
    };
    if ctx.account.client == ClientKind::Claude && item.installed {
        validate_id(id)?;
        let has_options = ctx
            .run(&["plugin", "configure", id, "--json"], LIST_TIMEOUT)
            .await
            .map(|out| claude::parse_configure(&out))
            .unwrap_or(false);
        item.setup = has_options;
        if !has_options {
            item.verbs.retain(|v| *v != Verb::Setup);
        }
    }
    Ok(Details {
        item,
        install_flow: install_flow(ctx.account.client),
    })
}

/// The marketplaces configured in Claude Code or Codex.
pub async fn marketplaces(ctx: &Ctx<'_>) -> Result<Vec<Marketplace>, MarketError> {
    match ctx.account.client {
        ClientKind::Claude => claude::parse_marketplaces(
            &ctx.run(&["plugin", "marketplace", "list", "--json"], LIST_TIMEOUT)
                .await?,
        ),
        ClientKind::Codex => codex::parse_marketplaces(
            &ctx.run(&["plugin", "marketplace", "list", "--json"], LIST_TIMEOUT)
                .await?,
        ),
        ClientKind::Gemini | ClientKind::OpenCode => Err(MarketError::Unsupported),
    }
}

/// How long `action` may take.
fn timeout_for(action: &Action) -> Duration {
    match action {
        Action::Install { .. }
        | Action::Update { .. }
        | Action::MarketplaceAdd { .. }
        | Action::MarketplaceUpdate { .. } => INSTALL_TIMEOUT,
        _ => CHANGE_TIMEOUT,
    }
}

/// Runs `action` in this account. A Claude result line is read for a
/// refused declared command; an OpenCode install is recorded.
pub async fn run(ctx: &Ctx<'_>, action: &Action) -> Result<(), MarketError> {
    let args = match ctx.account.client {
        ClientKind::Claude => claude::action_args(action)?,
        ClientKind::Codex => codex::action_args(action)?,
        ClientKind::Gemini => gemini::action_args(action)?,
        ClientKind::OpenCode => opencode::action_args(action)?,
    };
    let result = ctx.run_os(&args, timeout_for(action)).await;
    match ctx.account.client {
        // A refusal exits non-zero but its result line is on stdout.
        ClientKind::Claude => match result {
            Ok(out) => claude::parse_run_output(&out),
            Err(MarketError::Cli(msg)) => match claude::parse_run_output(&msg) {
                Err(MarketError::Cli(_)) | Ok(()) => Err(MarketError::Cli(msg)),
                other => other,
            },
            Err(e) => Err(e),
        },
        ClientKind::OpenCode => {
            result?;
            if let Action::Install { id, .. } = action {
                opencode::record_install(ctx.db, ctx.account.id, id)
                    .map_err(|e| MarketError::Cli(e.to_string()))?;
            }
            Ok(())
        }
        _ => result.map(|_| ()),
    }
}

/// Characters an id may have when it is typed into a shell (it is never
/// run by Nexum, but the user sees and runs it).
fn shell_safe(id: &str) -> Result<(), MarketError> {
    validate_id(id)?;
    if id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "@._/:-".contains(c))
    {
        Ok(())
    } else {
        Err(MarketError::InvalidId(id.into()))
    }
}

/// What a terminal run starts. `shell` is the user's default shell.
pub fn terminal_spec(
    ctx: &Ctx<'_>,
    action: &TerminalAction,
    shell: &Path,
) -> Result<TerminalSpec, MarketError> {
    let client = ctx.account.client;
    let cli = ctx.cli()?;
    let env = account_env(client, cli, ctx.account.config_dir.as_deref());
    // A shell for this account with `text` typed (the CLI's folder is first on PATH).
    let typed = |text: String| TerminalSpec {
        spec: LaunchSpec {
            program: shell.to_path_buf(),
            args: vec![],
            env: env.clone(),
        },
        prefill: Some(text),
    };
    let direct = |args: Vec<OsString>| TerminalSpec {
        spec: LaunchSpec {
            program: cli.to_path_buf(),
            args,
            env: env.clone(),
        },
        prefill: None,
    };
    let name = binary_name(client);
    match (client, action) {
        (ClientKind::Gemini, TerminalAction::Install { id }) => {
            Ok(direct(gemini::install_terminal_args(id)?))
        }
        (ClientKind::Gemini, TerminalAction::Setup { id }) => {
            validate_id(id)?;
            Ok(direct(gemini::setup_args(id)))
        }
        (ClientKind::Claude, TerminalAction::Setup { id }) => {
            shell_safe(id)?;
            Ok(typed(format!("{name} plugin configure {id}")))
        }
        (_, TerminalAction::AddConnector) => Ok(typed(format!("{name} mcp add "))),
        _ => Err(MarketError::Unsupported),
    }
}

/// The folder of the skill `id` (for "Open folder"), found again on disk.
pub fn skill_folder(ctx: &Ctx<'_>, id: &str) -> Result<PathBuf, MarketError> {
    skills::list(&ctx.account.to_ref(), ctx.home)
        .into_iter()
        .find(|s| s.item.id == id)
        .map(|s| s.dir)
        .ok_or_else(|| MarketError::InvalidId(id.into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An account of `client`.
    fn account(client: ClientKind) -> Account {
        Account {
            id: Uuid::now_v7(),
            client,
            name: "a".into(),
            color: "#fff".into(),
            config_dir: None,
            created_at: 0,
        }
    }

    #[test]
    fn run_refuses_mixed_providers() {
        let ok = [account(ClientKind::Claude), account(ClientKind::Claude)];
        assert_eq!(same_client(&ok).unwrap(), ClientKind::Claude);
        let mixed = [account(ClientKind::Claude), account(ClientKind::Codex)];
        assert!(matches!(
            same_client(&mixed),
            Err(MarketError::MixedProviders)
        ));
        assert!(matches!(same_client(&[]), Err(MarketError::MixedProviders)));
    }

    #[test]
    fn install_flow_per_provider() {
        assert_eq!(install_flow(ClientKind::Claude), InstallFlow::Direct);
        assert_eq!(install_flow(ClientKind::Codex), InstallFlow::Direct);
        assert_eq!(install_flow(ClientKind::Gemini), InstallFlow::Terminal);
        assert_eq!(install_flow(ClientKind::OpenCode), InstallFlow::Warn);
    }

    #[test]
    fn gemini_merge_matches_gallery_url_to_installed_source() {
        let gallery = vec![Item {
            id: "https://github.com/upstash/context7".into(),
            description: "Docs".into(),
            popularity: Some(super::super::Popularity::Stars(5)),
            verbs: vec![Verb::Install],
            ..Item::default()
        }];
        let installed = vec![Item {
            id: "context7".into(),
            url: Some("https://github.com/upstash/context7.git".into()),
            installed: true,
            verbs: vec![Verb::Uninstall],
            ..Item::default()
        }];
        let m = merge(ClientKind::Gemini, gallery, &installed);
        assert_eq!(m[0].id, "context7");
        assert!(m[0].installed);
        assert_eq!(m[0].verbs, vec![Verb::Uninstall]);
        assert_eq!(m[0].description, "Docs");
        assert_eq!(m[0].popularity, Some(super::super::Popularity::Stars(5)));
    }

    #[test]
    fn shell_typed_ids_are_restricted() {
        assert!(shell_safe("code-review@claude-plugins-official").is_ok());
        assert!(shell_safe("x; rm -rf ~").is_err());
        assert!(shell_safe("$(boom)").is_err());
    }
}
