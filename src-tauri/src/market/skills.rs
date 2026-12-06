//! Standalone skills an account has: `<skills folder>/<name>/SKILL.md`.
//! Only each file's frontmatter `name` and `description` are read (and only
//! from files of at most 64 KB); skill folders hold no credentials. Skills a
//! Gemini extension brings come from `gemini extensions list` instead.

use super::{Item, Kinds, Verb};
use crate::adapters::{AccountRef, ClientKind};
use std::path::{Path, PathBuf};

/// Largest SKILL.md that is read.
const MAX_SKILL_FILE: u64 = 64 * 1024;

/// A skill found on disk: its row and its folder (kept in the backend, for
/// "Open folder"; the frontend only ever gets the row).
pub struct SkillDir {
    pub item: Item,
    pub dir: PathBuf,
}

/// The skills folders of `account`, per CLI: the isolated config folder, or
/// the CLI's default under `home`.
pub fn roots(account: &AccountRef, home: &Path) -> Vec<PathBuf> {
    let cfg = account.config_dir.as_deref();
    match account.client {
        ClientKind::Claude => vec![
            cfg.map_or_else(|| home.join(".claude"), Path::to_path_buf)
                .join("skills"),
        ],
        ClientKind::Codex => vec![
            cfg.map_or_else(|| home.join(".codex"), Path::to_path_buf)
                .join("skills"),
        ],
        // GEMINI_CLI_HOME is a home: config lives in `<it>/.gemini`.
        ClientKind::Gemini => vec![cfg.unwrap_or(home).join(".gemini").join("skills")],
        ClientKind::OpenCode => {
            let base = cfg
                .map_or_else(|| home.join(".config"), |d| d.join("config"))
                .join("opencode");
            // OpenCode reads both spellings.
            vec![base.join("skill"), base.join("skills")]
        }
    }
}

/// Every skill in the account's skills folders, sorted by name.
pub fn list(account: &AccountRef, home: &Path) -> Vec<SkillDir> {
    let mut out: Vec<SkillDir> = roots(account, home)
        .into_iter()
        .filter_map(|root| std::fs::read_dir(root).ok())
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let dir = entry.path();
            let file = dir.join("SKILL.md");
            let meta = std::fs::metadata(&file).ok()?;
            if !meta.is_file() || meta.len() > MAX_SKILL_FILE {
                return None;
            }
            let text = std::fs::read_to_string(&file).ok()?;
            let folder = entry.file_name().to_string_lossy().into_owned();
            let (name, description) = frontmatter(&text);
            Some(SkillDir {
                item: Item {
                    id: format!("skill:{folder}"),
                    name: name.unwrap_or_else(|| folder.clone()),
                    description: description.unwrap_or_default(),
                    kinds: Kinds {
                        skill: true,
                        ..Kinds::default()
                    },
                    source: "skills".into(),
                    installed: true,
                    verbs: vec![Verb::OpenFolder],
                    ..Item::default()
                },
                dir,
            })
        })
        .collect();
    out.sort_by(|a, b| a.item.name.cmp(&b.item.name));
    out
}

/// The `name` and `description` of a `---`-fenced YAML frontmatter (plain
/// one-line values; surrounding quotes removed).
fn frontmatter(text: &str) -> (Option<String>, Option<String>) {
    let mut lines = text.lines();
    if lines.next().map(str::trim) != Some("---") {
        return (None, None);
    }
    let (mut name, mut description) = (None, None);
    for line in lines.take_while(|l| l.trim() != "---") {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value
            .trim()
            .trim_matches(|c| c == '"' || c == '\'')
            .to_string();
        match key.trim() {
            "name" if !value.is_empty() => name = Some(value),
            "description" if !value.is_empty() => description = Some(value),
            _ => {}
        }
    }
    (name, description)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An isolated account of `client` in `dir`.
    fn account(client: ClientKind, dir: &Path) -> AccountRef {
        AccountRef {
            id: uuid::Uuid::now_v7(),
            client,
            config_dir: Some(dir.to_path_buf()),
        }
    }

    /// Writes `<root>/<folder>/SKILL.md` with `text`.
    fn skill(root: &Path, folder: &str, text: &str) {
        std::fs::create_dir_all(root.join(folder)).unwrap();
        std::fs::write(root.join(folder).join("SKILL.md"), text).unwrap();
    }

    #[test]
    fn skills_frontmatter_name_and_description() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("skills");
        skill(
            &root,
            "a",
            "---\nname: alpha\ndescription: \"Does A\"\n---\n# body\n",
        );
        skill(&root, "b", "# no frontmatter\n");
        skill(
            &root,
            "big",
            &format!("---\nname: big\n---\n{}", "x".repeat(70_000)),
        );
        let found = list(&account(ClientKind::Claude, d.path()), Path::new("/nohome"));
        let names: Vec<&str> = found.iter().map(|s| s.item.name.as_str()).collect();
        assert_eq!(names, ["alpha", "b"]);
        assert_eq!(found[0].item.description, "Does A");
        assert_eq!(found[0].item.id, "skill:a");
        assert_eq!(found[0].item.verbs, vec![Verb::OpenFolder]);
        assert_eq!(found[0].dir, root.join("a"));
    }

    #[test]
    fn roots_per_client() {
        let home = Path::new("h");
        let default = |client| AccountRef {
            id: uuid::Uuid::now_v7(),
            client,
            config_dir: None,
        };
        assert_eq!(
            roots(&default(ClientKind::Claude), home),
            [home.join(".claude").join("skills")]
        );
        assert_eq!(
            roots(&default(ClientKind::Codex), home),
            [home.join(".codex").join("skills")]
        );
        assert_eq!(
            roots(&default(ClientKind::Gemini), home),
            [home.join(".gemini").join("skills")]
        );
        let oc = roots(&account(ClientKind::OpenCode, Path::new("acc")), home);
        assert_eq!(
            oc[1],
            Path::new("acc")
                .join("config")
                .join("opencode")
                .join("skills")
        );
    }
}
