//! "Always allow" rules, kept by Nexum per project (never written into the
//! account's CLI settings). Shell commands are allowed one exact command at
//! a time, so allowing `cargo test` never allows `cargo test && rm -rf ~`.

use crate::adapters::ClientKind;
use crate::storage::{Db, StorageError, enum_text, now_ms};
use rusqlite::params;
use uuid::Uuid;

/// Tools whose input is a shell command, matched exactly.
const SHELL_TOOLS: &[&str] = &["Bash"];

/// The pattern a new rule stores for `tool` and `input`: the exact command
/// for shell tools, `*` (anything in the project) for every other tool.
pub fn pattern_for(tool: &str, input: &serde_json::Value) -> String {
    if SHELL_TOOLS.contains(&tool) {
        input["command"].as_str().unwrap_or_default().to_string()
    } else {
        "*".into()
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

/// Whether a stored rule allows this request.
pub fn matches(
    db: &Db,
    project_id: Uuid,
    client: ClientKind,
    tool: &str,
    input: &serde_json::Value,
) -> Result<bool, StorageError> {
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
        assert!(matches(&db, p.id, ClientKind::Claude, "Bash", &input).unwrap());
        let worse = json!({"command": "cargo test && rm -rf ~"});
        assert!(!matches(&db, p.id, ClientKind::Claude, "Bash", &worse).unwrap());
        assert!(!matches(&db, p.id, ClientKind::Codex, "Bash", &input).unwrap());
    }

    #[test]
    fn non_shell_rule_matches_any_input() {
        let (_d, db) = test_db();
        let p = crate::projects::add(&db, std::path::Path::new("/p")).unwrap();
        add(
            &db,
            p.id,
            ClientKind::Claude,
            "Edit",
            &pattern_for("Edit", &json!({"file_path": "a.rs"})),
        )
        .unwrap();
        assert!(
            matches(
                &db,
                p.id,
                ClientKind::Claude,
                "Edit",
                &json!({"file_path": "b.rs"})
            )
            .unwrap()
        );
        assert!(!matches(&db, p.id, ClientKind::Claude, "Write", &json!({})).unwrap());
    }
}
