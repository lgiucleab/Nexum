//! Search and section filtering for marketplace lists. Catalogs hold
//! thousands of entries, so the frontend gets at most `limit` of them plus
//! the total, and the search runs here, in Rust.

use super::{Item, Section};

/// Keeps the items of `section` that match `search` (case-insensitive, in
/// name, description, author or id), in their order, cut to `limit`.
/// Returns them with how many matched in all.
pub fn apply(items: Vec<Item>, section: Section, search: &str, limit: usize) -> (Vec<Item>, usize) {
    let needle = search.trim().to_lowercase();
    let matching: Vec<Item> = items
        .into_iter()
        .filter(|i| match section {
            Section::All => true,
            Section::Plugins => i.kinds.plugin,
            Section::Skills => i.kinds.skill,
            Section::Connectors => i.kinds.connector,
        })
        .filter(|i| {
            needle.is_empty()
                || [
                    Some(&i.name),
                    Some(&i.description),
                    i.author.as_ref(),
                    Some(&i.id),
                ]
                .into_iter()
                .flatten()
                .any(|t| t.to_lowercase().contains(&needle))
        })
        .collect();
    let total = matching.len();
    (matching.into_iter().take(limit).collect(), total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::market::Kinds;

    /// An item named `name` with `description` and `kinds`.
    fn item(name: &str, description: &str, kinds: Kinds) -> Item {
        Item {
            id: name.into(),
            name: name.into(),
            description: description.into(),
            kinds,
            ..Item::default()
        }
    }

    #[test]
    fn filter_sections_and_search() {
        let items = vec![
            item(
                "a",
                "git helpers",
                Kinds {
                    plugin: true,
                    ..Kinds::default()
                },
            ),
            item(
                "b",
                "",
                Kinds {
                    skill: true,
                    connector: true,
                    ..Kinds::default()
                },
            ),
            item(
                "c",
                "git server",
                Kinds {
                    connector: true,
                    ..Kinds::default()
                },
            ),
        ];
        assert_eq!(apply(items.clone(), Section::Skills, "", 200).1, 1);
        assert_eq!(apply(items.clone(), Section::Connectors, "", 200).1, 2);
        let (found, _) = apply(items.clone(), Section::All, "GIT", 200);
        assert_eq!(found[0].name, "a");
        let (cut, total) = apply(items, Section::All, "git", 1);
        assert_eq!((cut.len(), total), (1, 2));
    }
}
