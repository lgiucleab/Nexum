//! Tests for Gemini extensions, against recorded CLI output.

use super::catalog::parse_gemini;
use super::gemini::*;
use crate::market::{Action, InstallFlow, MarketError, Verb};
use std::ffi::OsString;

const LIST: &str = include_str!("../../tests/fixtures/gemini/market/list.json");
const MCP_LIST: &str = include_str!("../../tests/fixtures/gemini/market/mcp_list.txt");
const GALLERY: &[u8] = include_bytes!("../../tests/fixtures/gemini/market/extensions.json");

/// The arguments as strings.
fn strs(args: Vec<OsString>) -> Vec<String> {
    args.into_iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
}

#[test]
fn installed_fixture_parses_and_ids_match_gallery() {
    let items = parse_installed(LIST).unwrap();
    assert_eq!(items.len(), 1);
    let c = &items[0];
    assert_eq!(c.id, "context7");
    assert!(c.installed && c.kinds.skill && c.kinds.connector && !c.hooks);
    assert!(c.setup && c.verbs.contains(&Verb::Setup));
    assert!(c.verbs.contains(&Verb::Enable) && c.verbs.contains(&Verb::Disable));
    let gallery = parse_gemini(GALLERY).unwrap();
    let g = gallery.iter().find(|g| g.name == "context7").unwrap();
    assert_eq!(
        normalize_source(&g.id),
        normalize_source(c.url.as_deref().unwrap())
    );
    // No paths, setting values or skill bodies are carried.
    assert!(!serde_json::to_string(&items).unwrap().contains("redacted"));
}

#[test]
fn extension_skills_are_listed() {
    let skills = parse_skills(LIST).unwrap();
    let names: Vec<&str> = skills.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["find-docs", "context7-mcp", "context7-cli"]);
    assert!(
        skills
            .iter()
            .all(|s| s.kinds.skill && s.installed && s.verbs.is_empty())
    );
    assert_eq!(skills[0].source, "context7");
    // Only the first line of a long description.
    assert!(!skills[0].description.contains('\n'));
}

#[test]
fn normalize_source_strips_git_suffix_and_slash() {
    assert_eq!(
        normalize_source("https://GitHub.com/Upstash/context7.git/"),
        "https://github.com/Upstash/context7"
    );
    assert_eq!(
        normalize_source("https://github.com/a/b"),
        "https://github.com/a/b"
    );
}

#[test]
fn connectors_never_contain_env_values() {
    let items = parse_connectors(MCP_LIST);
    let text = serde_json::to_string(&items).unwrap();
    assert!(!text.contains("dummysecret"), "{text}");
    let names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
    assert_eq!(names, ["test-stdio", "test-http", "context7"]);
    assert_eq!(items[0].description, "stdio · /usr/bin/true");
    assert_eq!(items[1].description, "http · https://example.invalid");
    assert_eq!(items[0].verbs, vec![Verb::Remove]);
    // An extension's own server goes with its extension.
    assert!(items[2].verbs.is_empty());
    assert_eq!(items[2].source, "context7");
}

#[test]
fn action_args_use_the_extension_name() {
    let a = |action| strs(action_args(&action).unwrap());
    assert_eq!(
        a(Action::Uninstall {
            id: "context7".into()
        }),
        ["extensions", "uninstall", "context7"]
    );
    assert_eq!(
        a(Action::Disable {
            id: "context7".into()
        }),
        ["extensions", "disable", "context7"]
    );
    assert_eq!(
        a(Action::Update {
            id: "context7".into(),
            accept: None
        }),
        ["extensions", "update", "context7"]
    );
    assert_eq!(
        a(Action::ConnectorRemove { name: "s".into() }),
        ["mcp", "remove", "s", "--scope", "user"]
    );
    assert_eq!(
        strs(setup_args("context7")),
        ["extensions", "config", "context7"]
    );
}

#[test]
fn install_goes_to_terminal() {
    assert_eq!(install_flow(), InstallFlow::Terminal);
    assert!(matches!(
        action_args(&Action::Install {
            id: "https://github.com/a/b".into(),
            accept: None
        }),
        Err(MarketError::Unsupported)
    ));
    assert_eq!(
        strs(install_terminal_args("https://github.com/a/b").unwrap()),
        ["extensions", "install", "https://github.com/a/b"]
    );
}

#[test]
fn ids_that_look_like_flags_are_refused() {
    assert!(matches!(
        install_terminal_args("--consent"),
        Err(MarketError::InvalidId(_))
    ));
    assert!(matches!(
        action_args(&Action::Uninstall { id: "--all".into() }),
        Err(MarketError::InvalidId(_))
    ));
}

#[test]
fn terminal_ids_refuse_cmd_metacharacters() {
    // On Windows `gemini` is a .cmd shim, so `&`, `%` or `^` in an argument would reach cmd.exe.
    assert!(install_terminal_args("https://github.com/owner/ext").is_ok());
    assert!(install_terminal_args("https://host/x&calc").is_err());
    assert!(install_terminal_args("https://host/%PATH%").is_err());
}
