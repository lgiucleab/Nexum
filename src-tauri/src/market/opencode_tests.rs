//! Tests for OpenCode plugins: Nexum's install records, the config file's
//! path (never opened), connectors and arguments.

use super::opencode::*;
use crate::accounts;
use crate::adapters::{AccountRef, ClientKind};
use crate::market::{Action, InstallFlow, MarketError, Verb};
use crate::storage::test_db;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

const MCP_LIST: &str = include_str!("../../tests/fixtures/opencode/market/mcp_list.txt");

/// The arguments as strings.
fn strs(args: Vec<OsString>) -> Vec<String> {
    args.into_iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
}

#[test]
fn records_are_per_account_and_deleted_with_the_account() {
    let (_d, db) = test_db();
    let a = accounts::create(&db, ClientKind::OpenCode, "A", "#fff", None).unwrap();
    let b = accounts::create(&db, ClientKind::OpenCode, "B", "#fff", None).unwrap();
    record_install(&db, a.id, "opencode-foo").unwrap();
    record_install(&db, a.id, "opencode-foo").unwrap(); // twice is fine
    record_install(&db, b.id, "@x/bar").unwrap();
    assert_eq!(recorded(&db, a.id).unwrap(), ["opencode-foo"]);
    accounts::remove(&db, a.id).unwrap();
    assert!(recorded(&db, a.id).unwrap().is_empty());
    assert_eq!(recorded(&db, b.id).unwrap(), ["@x/bar"]);
}

#[test]
fn forget_removes_one_record() {
    let (_d, db) = test_db();
    let a = accounts::create(&db, ClientKind::OpenCode, "A", "#fff", None).unwrap();
    record_install(&db, a.id, "one").unwrap();
    record_install(&db, a.id, "two").unwrap();
    forget(&db, a.id, "one").unwrap();
    let items = installed_items(&db, a.id).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].id, "two");
    assert!(items[0].installed);
    assert_eq!(items[0].verbs, vec![Verb::Uninstall]);
}

#[test]
fn config_file_path_for_isolated_and_default_accounts() {
    let home = Path::new("home");
    let isolated = AccountRef {
        id: uuid::Uuid::now_v7(),
        client: ClientKind::OpenCode,
        config_dir: Some(PathBuf::from("acc")),
    };
    assert_eq!(
        config_file(&isolated, home),
        Path::new("acc")
            .join("config")
            .join("opencode")
            .join("opencode.json")
    );
    let default = AccountRef {
        config_dir: None,
        ..isolated
    };
    assert_eq!(
        config_file(&default, home),
        home.join(".config").join("opencode").join("opencode.json")
    );
}

#[test]
fn connectors_never_contain_env_values() {
    let items = parse_connectors(MCP_LIST);
    let text = serde_json::to_string(&items).unwrap();
    assert!(!text.contains("dummysecret"), "{text}");
    let names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
    assert_eq!(names, ["test-stdio", "test-http", "off"]);
    assert_eq!(items[0].description, "local · /usr/bin/true");
    assert_eq!(items[1].description, "remote · https://example.invalid/mcp");
    assert_eq!(items[2].enabled, Some(false));
    assert_eq!(items[0].enabled, Some(true));
    // OpenCode has no command to remove a server.
    assert!(items.iter().all(|i| i.verbs.is_empty()));
}

#[test]
fn install_is_global_to_the_account() {
    assert_eq!(
        strs(
            action_args(&Action::Install {
                id: "opencode-foo".into(),
                accept: None
            })
            .unwrap()
        ),
        ["plugin", "opencode-foo", "--global"]
    );
    assert_eq!(install_flow(), InstallFlow::Warn);
    for a in [
        Action::Uninstall { id: "x".into() },
        Action::ConnectorRemove { name: "x".into() },
    ] {
        assert!(matches!(action_args(&a), Err(MarketError::Unsupported)));
    }
}

#[test]
fn ids_that_look_like_flags_are_refused() {
    let err = action_args(&Action::Install {
        id: "--force".into(),
        accept: None,
    })
    .unwrap_err();
    assert!(matches!(err, MarketError::InvalidId(_)));
}
