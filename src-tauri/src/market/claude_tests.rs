//! Tests for the Claude Code marketplace, against recorded CLI output.

use super::claude::*;
use crate::market::{Action, MarketError, Popularity, Verb};
use std::ffi::OsString;

const AVAILABLE: &str = include_str!("../../tests/fixtures/claude/market/available.json");
const INSTALLED: &str = include_str!("../../tests/fixtures/claude/market/installed.json");
const MARKETPLACES: &str = include_str!("../../tests/fixtures/claude/market/marketplaces.json");
const DETAILS_HOOKS: &str = include_str!("../../tests/fixtures/claude/market/details_hooks.txt");
const DETAILS_MCP: &str = include_str!("../../tests/fixtures/claude/market/details_mcp.txt");
const DETAILS_PLAIN: &str = include_str!("../../tests/fixtures/claude/market/details_plain.txt");
const REFUSED: &str =
    include_str!("../../tests/fixtures/claude/market/install_command_refused_stdout.txt");
const MCP_LIST: &str = include_str!("../../tests/fixtures/claude/market/mcp_list.txt");

/// The arguments as strings.
fn strs(args: Vec<OsString>) -> Vec<String> {
    args.into_iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
}

#[test]
fn available_fixture_parses() {
    let items = parse_available(AVAILABLE).unwrap();
    assert_eq!(items.len(), 19);
    let x = items
        .iter()
        .find(|i| i.id == "xcode@claude-plugins-official")
        .unwrap();
    assert_eq!(x.name, "xcode");
    assert_eq!(x.source, "claude-plugins-official");
    assert!(x.kinds.plugin && !x.installed);
    assert_eq!(x.verbs, vec![Verb::Install]);
    let c = items.iter().find(|i| i.id.starts_with("42crunch")).unwrap();
    assert_eq!(c.popularity, Some(Popularity::Installs(3583)));
    assert_eq!(
        c.url.as_deref(),
        Some("https://github.com/42Crunch-AI/claude-plugins.git")
    );
    // An entry without a description still parses.
    assert!(items.iter().any(|i| i.description.is_empty()));
}

#[test]
fn installed_fixture_marks_enabled() {
    let items = parse_installed(INSTALLED).unwrap();
    let cr = items.iter().find(|i| i.name == "code-review").unwrap();
    assert_eq!(cr.enabled, Some(false));
    assert!(cr.installed);
    assert_eq!(cr.version.as_deref(), Some("1.0.1"));
    assert!(cr.verbs.contains(&Verb::Enable) && !cr.verbs.contains(&Verb::Disable));
    let sg = items
        .iter()
        .find(|i| i.name == "security-guidance")
        .unwrap();
    assert!(sg.verbs.contains(&Verb::Disable));
    assert!(sg.verbs.contains(&Verb::Uninstall) && sg.verbs.contains(&Verb::Update));
    // Install paths are never carried.
    assert!(!serde_json::to_string(&items).unwrap().contains("redacted"));
}

#[test]
fn marketplaces_fixture_parses() {
    let m = parse_marketplaces(MARKETPLACES).unwrap();
    assert_eq!(m.len(), 1);
    assert_eq!(m[0].name, "claude-plugins-official");
    assert_eq!(m[0].source, "anthropics/claude-plugins-official");
}

#[test]
fn details_give_hooks_skills_and_connectors() {
    let h = parse_details(DETAILS_HOOKS);
    assert!(h.hooks && !h.skill && !h.connector);
    let m = parse_details(DETAILS_MCP);
    assert!(m.connector && !m.hooks);
    let p = parse_details(DETAILS_PLAIN);
    assert!(p.skill && !p.hooks && !p.connector);
}

#[test]
fn refused_install_reports_the_shown_command() {
    let err = parse_run_output(REFUSED).unwrap_err();
    let MarketError::NeedsConfirmation(c) = err else {
        panic!("{err:?}")
    };
    assert_eq!(c.command, "xcrun agent plugin path --plugin-format claude");
    assert_eq!(c.mode.as_deref(), Some("link"));
    assert_eq!(
        c.sha256,
        "ec5785222c72bf01ccb5fd83f66a03a6947d8bde7fcc499b939c56de9ef922b1"
    );
}

#[test]
fn ok_and_failed_run_lines() {
    assert!(parse_run_output("noise\n{\"outcome\":\"ok\",\"message\":\"done\"}\n").is_ok());
    let err =
        parse_run_output("{\"outcome\":\"failed\",\"message\":\"no such plugin\"}").unwrap_err();
    assert!(matches!(err, MarketError::Cli(ref m) if m == "no such plugin"));
}

#[test]
fn connectors_never_contain_env_values() {
    let items = parse_connectors(MCP_LIST);
    let names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "plugin:github:github",
            "test-http",
            "test-stdio",
            "test-args"
        ]
    );
    let text = serde_json::to_string(&items).unwrap();
    assert!(!text.contains("dummysecret"), "{text}");
    let args = items.iter().find(|i| i.name == "test-args").unwrap();
    assert_eq!(args.description, "stdio · npx");
    let http = items.iter().find(|i| i.name == "test-http").unwrap();
    assert_eq!(http.description, "HTTP · https://example.invalid");
    // A plugin's own server is removed with its plugin, not here.
    assert!(items[0].verbs.is_empty());
    assert_eq!(http.verbs, vec![Verb::Remove]);
    assert!(items.iter().all(|i| i.kinds.connector && i.installed));
}

#[test]
fn install_with_accept_passes_the_cli_hash() {
    let args = strs(
        action_args(&Action::Install {
            id: "xcode@m".into(),
            accept: Some("abc123".into()),
        })
        .unwrap(),
    );
    assert_eq!(
        args,
        [
            "plugin",
            "install",
            "xcode@m",
            "--json",
            "--accept-command",
            "abc123"
        ]
    );
}

#[test]
fn other_action_args() {
    let a = |action| strs(action_args(&action).unwrap());
    assert_eq!(
        a(Action::Disable { id: "p@m".into() }),
        ["plugin", "disable", "p@m", "--json"]
    );
    assert_eq!(
        a(Action::MarketplaceRemove { name: "m".into() }),
        [
            "plugin",
            "marketplace",
            "remove",
            "m",
            "--scope",
            "user",
            "--json"
        ]
    );
    assert_eq!(
        a(Action::ConnectorRemove { name: "srv".into() }),
        ["mcp", "remove", "srv"]
    );
    assert_eq!(
        strs(setup_args("p@m")),
        ["plugin", "configure", "p@m", "--values-stdin"]
    );
}

#[test]
fn ids_that_look_like_flags_are_refused() {
    let err = action_args(&Action::Uninstall { id: "--all".into() }).unwrap_err();
    assert!(matches!(err, MarketError::InvalidId(_)));
    let err = action_args(&Action::Install {
        id: "p@m".into(),
        accept: Some("--x".into()),
    })
    .unwrap_err();
    assert!(matches!(err, MarketError::InvalidId(_)));
}

#[test]
fn configure_with_options_needs_setup() {
    assert!(!parse_configure(
        r#"{"pluginId":"p","schema":{},"unconfigured":[]}"#
    ));
    assert!(parse_configure(r#"{"schema":{"token":{"type":"string"}}}"#));
    assert!(!parse_configure("not json"));
}
