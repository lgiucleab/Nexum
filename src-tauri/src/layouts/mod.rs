//! Split-grid layouts, one per project: which session, terminal or command
//! each pane shows. The panes are kept as JSON the frontend owns.

use crate::storage::{Db, StorageError, next_stamp, uuid_from};
use crate::sync::outbox::{self, RecordKind};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// A project's split grid: the layout kind (e.g. "one", "two", "grid") and
/// the pane contents, which only the frontend interprets.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    pub project_id: Uuid,
    pub kind: String,
    pub panes: serde_json::Value,
}

/// The project's saved layout, if any.
pub fn get(db: &Db, project_id: Uuid) -> Result<Option<Layout>, StorageError> {
    db.with(|c| {
        c.query_row(
            "SELECT project_id, kind, panes_json FROM layouts WHERE project_id = ?1",
            [project_id.to_string()],
            |r| {
                let panes: String = r.get(2)?;
                Ok(Layout {
                    project_id: uuid_from(&r.get::<_, String>(0)?)?,
                    kind: r.get(1)?,
                    panes: serde_json::from_str(&panes).map_err(|e| {
                        rusqlite::Error::FromSqlConversionFailure(
                            2,
                            rusqlite::types::Type::Text,
                            Box::new(e),
                        )
                    })?,
                })
            },
        )
        .optional()
    })
}

/// Saves the layout, replacing the project's previous one.
pub fn save(db: &Db, layout: &Layout) -> Result<(), StorageError> {
    let panes = layout.panes.to_string();
    db.tx(|c| {
        // On replace the row keeps its first id, so the synced record is stable.
        let id: String = c.query_row(
            "INSERT INTO layouts (id, project_id, kind, panes_json, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (project_id) DO UPDATE SET
                 kind = excluded.kind, panes_json = excluded.panes_json, updated_at = excluded.updated_at
             RETURNING id",
            params![
                Uuid::now_v7().to_string(),
                layout.project_id.to_string(),
                layout.kind,
                panes,
                next_stamp(c, "layouts", "project_id", &layout.project_id.to_string())?
            ],
            |r| r.get(0),
        )?;
        outbox::enqueue(c, uuid_from(&id)?, RecordKind::Layout, false)
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_db;

    #[test]
    fn layout_save_replaces_previous() {
        let (_d, db) = test_db();
        let p = crate::projects::add(
            &db,
            &std::env::temp_dir().join(uuid::Uuid::now_v7().to_string()),
        )
        .unwrap();
        assert_eq!(get(&db, p.id).unwrap(), None);
        let first = Layout {
            project_id: p.id,
            kind: "two".into(),
            panes: serde_json::json!([null, null]),
        };
        save(&db, &first).unwrap();
        let second = Layout {
            project_id: p.id,
            kind: "grid".into(),
            panes: serde_json::json!([{"kind": "terminal"}]),
        };
        save(&db, &second).unwrap();
        assert_eq!(get(&db, p.id).unwrap(), Some(second));
        let rows: i64 = db
            .with(|c| c.query_row("SELECT COUNT(*) FROM layouts", [], |r| r.get(0)))
            .unwrap();
        assert_eq!(rows, 1);
    }
}
