//! The marketplace service against the fake CLI and a fake catalog fetcher:
//! Discover without the CLI, installed state merged into Discover, and the
//! installed-list cache.

mod common;

use async_trait::async_trait;
use nexum_lib::accounts::Account;
use nexum_lib::adapters::ClientKind;
use nexum_lib::market::catalog::Fetcher;
use nexum_lib::market::service::{Ctx, MarketState, items};
use nexum_lib::market::{Section, Verb, View};
use nexum_lib::storage::Db;
use std::ffi::OsString;
use std::path::Path;

/// Serves the recorded Gemini gallery for any URL.
struct Gallery;

#[async_trait]
impl Fetcher for Gallery {
    async fn get(&self, _url: &str) -> Result<Vec<u8>, String> {
        Ok(std::fs::read(common::fixture("gemini", "market/extensions.json")).unwrap())
    }
}

/// An account of `client` with the CLI's default login.
fn account(client: ClientKind) -> Account {
    Account {
        id: uuid::Uuid::now_v7(),
        client,
        name: "A".into(),
        color: "#fff".into(),
        config_dir: None,
        created_at: 0,
    }
}

/// Fake CLI environment printing `fixtures` (one per spawn, the last
/// repeating) and logging every run to `<dir>/argv.log`.
fn fake_env(dir: &Path, fixtures: &[std::path::PathBuf]) -> Vec<(OsString, OsString)> {
    let list = fixtures
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>()
        .join(";");
    vec![
        ("FAKE_CLI_MODE".into(), "print".into()),
        ("FAKE_CLI_FIXTURE".into(), list.into()),
        ("FAKE_CLI_COUNTER".into(), dir.join("counter").into()),
        ("FAKE_CLI_ARGV_LOG".into(), dir.join("argv.log").into()),
    ]
}

/// How many times the fake CLI ran.
fn runs(dir: &Path) -> usize {
    std::fs::read_to_string(dir.join("argv.log")).map_or(0, |t| t.lines().count())
}

#[tokio::test]
async fn missing_cli_still_returns_catalog() {
    let d = tempfile::tempdir().unwrap();
    let db = Db::open(&d.path().join("n.db"), &[7; 32]).unwrap();
    let acc = account(ClientKind::Gemini);
    let ctx = Ctx {
        account: &acc,
        cli: None,
        db: &db,
        data_dir: d.path(),
        home: d.path(),
        fetcher: &Gallery,
        now: chrono::Utc::now(),
        extra_env: vec![],
    };
    let page = items(
        &ctx,
        &MarketState::default(),
        View::Discover,
        Section::All,
        "",
        false,
    )
    .await
    .unwrap();
    assert!(page.cli_missing);
    assert_eq!(page.total, 16);
    assert!(page.items.iter().all(|i| !i.installed));
    assert_eq!(page.catalog.unwrap().source, "geminicli.com");
    // Installed: nothing to ask, still no error.
    let page = items(
        &ctx,
        &MarketState::default(),
        View::Installed,
        Section::All,
        "",
        false,
    )
    .await
    .unwrap();
    assert!(page.cli_missing && page.items.is_empty());
}

#[tokio::test]
async fn discover_marks_installed_items() {
    let d = tempfile::tempdir().unwrap();
    let db = Db::open(&d.path().join("n.db"), &[7; 32]).unwrap();
    let acc = account(ClientKind::Claude);
    let f = |n: &str| common::fixture("claude", &format!("market/{n}"));
    let ctx = Ctx {
        account: &acc,
        cli: Some(common::fake_cli()),
        db: &db,
        data_dir: d.path(),
        home: d.path(),
        fetcher: &Gallery,
        now: chrono::Utc::now(),
        extra_env: fake_env(
            d.path(),
            &[
                f("available.json"),
                f("installed.json"),
                f("details_plain.txt"),
            ],
        ),
    };
    let page = items(
        &ctx,
        &MarketState::default(),
        View::Discover,
        Section::All,
        "",
        false,
    )
    .await
    .unwrap();
    let cr = page.items.iter().find(|i| i.name == "code-review").unwrap();
    assert!(cr.installed);
    assert!(cr.verbs.contains(&Verb::Uninstall) && !cr.verbs.contains(&Verb::Install));
    assert!(cr.kinds.skill, "flags from plugin details");
    let x = page.items.iter().find(|i| i.name == "xcode").unwrap();
    assert_eq!(x.verbs, vec![Verb::Install]);
}

#[tokio::test]
async fn installed_list_is_cached_until_invalidated() {
    let d = tempfile::tempdir().unwrap();
    let db = Db::open(&d.path().join("n.db"), &[7; 32]).unwrap();
    let acc = account(ClientKind::Codex);
    let ctx = Ctx {
        account: &acc,
        cli: Some(common::fake_cli()),
        db: &db,
        data_dir: d.path(),
        home: d.path(),
        fetcher: &Gallery,
        now: chrono::Utc::now(),
        extra_env: fake_env(
            d.path(),
            &[common::fixture("codex", "market/installed.json")],
        ),
    };
    let state = MarketState::default();
    let first = items(&ctx, &state, View::Installed, Section::Plugins, "", false)
        .await
        .unwrap();
    assert_eq!(first.items.len(), 1);
    items(&ctx, &state, View::Installed, Section::Plugins, "", false)
        .await
        .unwrap();
    assert_eq!(runs(d.path()), 1, "second load uses the cache");
    state.invalidate(acc.id);
    items(&ctx, &state, View::Installed, Section::Plugins, "", false)
        .await
        .unwrap();
    assert_eq!(runs(d.path()), 2);
}
