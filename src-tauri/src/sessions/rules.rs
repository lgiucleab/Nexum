//! "Always allow" rules, kept by Nexum per project (never written into the
//! account's CLI settings). How far a rule reaches depends on the tool:
//! - shell tools: one exact command, so allowing `cargo test` never allows
//!   `cargo test && rm -rf ~`;
//! - file tools: any path, but only inside the project (or its worktree);
//! - every other tool: exactly the input that was allowed, nothing else.

use crate::adapters::ClientKind;
use crate::storage::{Db, StorageError, enum_text, now_ms};
use rusqlite::params;
use std::path::{Component, Path, PathBuf};
use uuid::Uuid;

/// Tools whose input is a shell command, matched exactly.
const SHELL_TOOLS: &[&str] = &["Bash"];

/// Tools that work on files, with the input field holding the path. Their
/// rules cover the whole project, never files outside it.
const FILE_TOOLS: &[(&str, &str)] = &[
    ("Read", "file_path"),
    ("Edit", "file_path"),
    ("MultiEdit", "file_path"),
    ("Write", "file_path"),
    ("NotebookEdit", "notebook_path"),
    ("Glob", "path"),
    ("Grep", "path"),
];

/// The path field of a file tool, or `None` for any other tool.
fn file_field(tool: &str) -> Option<&'static str> {
    FILE_TOOLS.iter().find(|(t, _)| *t == tool).map(|(_, f)| *f)
}

/// The pattern a new rule stores for `tool` and `input`: the exact command
/// for shell tools, `*` for file tools, the exact input for anything else.
pub fn pattern_for(tool: &str, input: &serde_json::Value) -> String {
    if SHELL_TOOLS.contains(&tool) {
        input["command"].as_str().unwrap_or_default().to_string()
    } else if file_field(tool).is_some() {
        "*".into()
    } else {
        input.to_string()
    }
}

/// Remembers "always allow" for `tool` with `pattern` in a project.
pub fn add(
    db: &Db,
    project_id: Uuid,
    client: ClientKind,
    tool: &str,
    pattern: &str,
) -> Result<(), StorageError> {
    db.with(|c| {
        c.execute(
            "INSERT INTO permission_rules (id, project_id, client, tool, pattern, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                Uuid::now_v7().to_string(),
                project_id.to_string(),
                enum_text(&client),
                tool,
                pattern,
                now_ms()
            ],
        )
    })?;
    Ok(())
}

/// Whether a stored rule allows this request. `root` is the folder the
/// session works in; file tools are only allowed inside it.
pub fn matches(
    db: &Db,
    project_id: Uuid,
    client: ClientKind,
    tool: &str,
    input: &serde_json::Value,
    root: &Path,
) -> Result<bool, StorageError> {
    if let Some(field) = file_field(tool) {
        let inside = match input[field].as_str() {
            Some(p) => is_inside(root, &root.join(p)),
            // Glob and Grep search the session's folder when no path is given.
            None => matches!(tool, "Glob" | "Grep"),
        };
        if !inside {
            return Ok(false);
        }
    }
    let wanted = pattern_for(tool, input);
    if wanted.is_empty() {
        return Ok(false); // a shell request without a command never matches
    }
    db.with(|c| {
        c.query_row(
            "SELECT EXISTS (SELECT 1 FROM permission_rules
             WHERE project_id = ?1 AND client = ?2 AND tool = ?3 AND pattern = ?4)",
            params![project_id.to_string(), enum_text(&client), tool, wanted],
            |r| r.get(0),
        )
    })
}

/// Whether `path` is `root` or inside it, after resolving `..` and symlinks
/// (of the part of the path that exists).
fn is_inside(root: &Path, path: &Path) -> bool {
    resolve(path).starts_with(resolve(root))
}

/// Resolves `.` and `..` by hand, then symlinks through the longest part of
/// the path that exists, so not-yet-created files can be checked too.
fn resolve(path: &Path) -> PathBuf {
    let mut clean = PathBuf::new();
    for c in path.components() {
        match c {
            Component::ParentDir => {
                clean.pop();
            }
            Component::CurDir => {}
            other => clean.push(other),
        }
    }
    let mut rest = Vec::new();
    let mut base = clean.as_path();
    loop {
        if let Ok(real) = base.canonicalize() {
            return rest.iter().rev().fold(real, |acc, part| acc.join(part));
        }
        match (base.parent(), base.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_owned());
                base = parent;
            }
            _ => return clean,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_db;
    use serde_json::json;

    #[test]
    fn bash_rule_matches_exact_command_only() {
        let (_d, db) = test_db();
        let p = crate::projects::add(&db, std::path::Path::new("/p")).unwrap();
        let input = json!({"command": "cargo test"});
        add(
            &db,
            p.id,
            ClientKind::Claude,
            "Bash",
            &pattern_for("Bash", &input),
        )
        .unwrap();
        let root = std::path::Path::new("/p");
        assert!(matches(&db, p.id, ClientKind::Claude, "Bash", &input, root).unwrap());
        let worse = json!({"command": "cargo test && rm -rf ~"});
        assert!(!matches(&db, p.id, ClientKind::Claude, "Bash", &worse, root).unwrap());
        assert!(!matches(&db, p.id, ClientKind::Codex, "Bash", &input, root).unwrap());
    }

    #[test]
    fn file_rule_matches_only_inside_the_project() {
        let (d, db) = test_db();
        let root = d.path().join("proj");
        std::fs::create_dir_all(root.join("src")).unwrap();
        let p = crate::projects::add(&db, &root).unwrap();
        let ok = |input: serde_json::Value| {
            matches(&db, p.id, ClientKind::Claude, "Edit", &input, &root).unwrap()
        };
        add(
            &db,
            p.id,
            ClientKind::Claude,
            "Edit",
            &pattern_for("Edit", &json!({"file_path": "src/a.rs"})),
        )
        .unwrap();
        assert!(ok(json!({"file_path": root.join("src/b.rs")})));
        assert!(
            ok(json!({"file_path": "src/new.rs"})),
            "relative paths resolve inside the project"
        );
        assert!(!ok(json!({"file_path": d.path().join("outside.txt")})));
        assert!(
            !ok(json!({"file_path": root.join("../escape.txt")})),
            "no escaping with .."
        );
        assert!(!ok(json!({"file_path": "/etc/hosts"})));
        assert!(!ok(json!({})), "a file tool without a path never matches");
    }

    #[test]
    fn other_tools_match_exact_input_only() {
        let (d, db) = test_db();
        let p = crate::projects::add(&db, d.path()).unwrap();
        let fetch = json!({"url": "https://example.com", "prompt": "read"});
        add(
            &db,
            p.id,
            ClientKind::Claude,
            "WebFetch",
            &pattern_for("WebFetch", &fetch),
        )
        .unwrap();
        assert!(matches(&db, p.id, ClientKind::Claude, "WebFetch", &fetch, d.path()).unwrap());
        let other = json!({"url": "https://evil.example", "prompt": "read"});
        assert!(!matches(&db, p.id, ClientKind::Claude, "WebFetch", &other, d.path()).unwrap());
    }
}
