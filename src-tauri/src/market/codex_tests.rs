//! Tests for the Codex marketplace, against recorded CLI output.

use super::codex::*;
use crate::market::{Action, InstallFlow, MarketError, Verb};
use std::ffi::OsString;

const AVAILABLE: &str = include_str!("../../tests/fixtures/codex/market/available.json");
const INSTALLED: &str = include_str!("../../tests/fixtures/codex/market/installed.json");
const MARKETPLACES: &str = include_str!("../../tests/fixtures/codex/market/marketplaces.json");
const MCP_LIST: &str = include_str!("../../tests/fixtures/codex/market/mcp_list.json");

/// The arguments as strings.
fn strs(args: Vec<OsString>) -> Vec<String> {
    args.into_iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
}

#[test]
fn available_fixture_parses() {
    let items = parse_list(AVAILABLE).unwrap();
    assert_eq!(items.len(), 12);
    let i = &items[0];
    assert_eq!(
        i.id,
        "42crunch-api-security-testing@claude-plugins-official"
    );
    assert_eq!(i.source, "claude-plugins-official");
    assert!(!i.installed && i.kinds.plugin);
    assert_eq!(i.verbs, vec![Verb::Install]);
}

#[test]
fn installed_fixture_parses() {
    let items = parse_list(INSTALLED).unwrap();
    assert_eq!(items.len(), 1);
    assert!(items[0].installed);
    assert_eq!(items[0].enabled, Some(true));
    assert_eq!(items[0].version.as_deref(), Some("1.0.1"));
    assert_eq!(items[0].verbs, vec![Verb::Uninstall]);
    assert!(!serde_json::to_string(&items).unwrap().contains("redacted"));
}

#[test]
fn marketplaces_fixture_parses() {
    let m = parse_marketplaces(MARKETPLACES).unwrap();
    assert_eq!(m[0].name, "claude-plugins-official");
    assert_eq!(
        m[0].source,
        "https://github.com/anthropics/claude-plugins-official.git"
    );
}

#[test]
fn connectors_never_contain_env_values() {
    let items = parse_connectors(MCP_LIST).unwrap();
    let text = serde_json::to_string(&items).unwrap();
    assert!(!text.contains("dummysecret"), "{text}");
    let http = items.iter().find(|i| i.name == "test-http").unwrap();
    assert_eq!(
        http.description,
        "streamable_http · https://example.invalid/mcp"
    );
    let stdio = items.iter().find(|i| i.name == "test-stdio").unwrap();
    assert_eq!(stdio.description, "stdio · /usr/bin/true");
    assert_eq!(stdio.verbs, vec![Verb::Remove]);
    assert_eq!(stdio.enabled, Some(true));
}

#[test]
fn add_and_remove_args() {
    let a = |action| strs(action_args(&action).unwrap());
    assert_eq!(
        a(Action::Install {
            id: "p@m".into(),
            accept: None
        }),
        ["plugin", "add", "p@m", "--json"]
    );
    assert_eq!(
        a(Action::Uninstall { id: "p@m".into() }),
        ["plugin", "remove", "p@m", "--json"]
    );
    assert_eq!(
        a(Action::MarketplaceUpdate { name: "m".into() }),
        ["plugin", "marketplace", "upgrade", "m", "--json"]
    );
    assert_eq!(
        a(Action::ConnectorRemove { name: "s".into() }),
        ["mcp", "remove", "s"]
    );
}

#[test]
fn enable_unsupported_unless_cli_has_it() {
    for action in [
        Action::Enable { id: "p@m".into() },
        Action::Disable { id: "p@m".into() },
        Action::Update {
            id: "p@m".into(),
            accept: None,
        },
    ] {
        assert!(matches!(
            action_args(&action),
            Err(MarketError::Unsupported)
        ));
    }
}

#[test]
fn ids_that_look_like_flags_are_refused() {
    let err = action_args(&Action::Uninstall { id: "-x".into() }).unwrap_err();
    assert!(matches!(err, MarketError::InvalidId(_)));
}

#[test]
fn codex_installs_run_directly() {
    assert_eq!(install_flow(), InstallFlow::Direct);
}
