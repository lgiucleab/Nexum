//! Usage snapshots: the limits each account's CLI last reported. Limits only
//! arrive with a turn, so the UI shows the latest snapshot and its age. The
//! limits screen also reads a week of snapshots (for forecasts) and the
//! summed per-turn cost of each account's sessions.

pub mod probe;

use crate::events::UsageInfo;
use crate::storage::{Db, StorageError, now_ms};
use chrono::{DateTime, TimeZone, Utc};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// One stored reading.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSnapshot {
    pub ts: i64,
    /// The CLI's own status word, e.g. `allowed` or `allowed_warning`.
    pub status: Option<String>,
    pub usage: UsageInfo,
    pub cost_usd: Option<f64>,
}

/// Stores a reading for an account.
pub fn record(
    db: &Db,
    account_id: Uuid,
    usage: &UsageInfo,
    status: Option<&str>,
    cost_usd: Option<f64>,
) -> Result<(), StorageError> {
    let ms = |t: Option<DateTime<Utc>>| t.map(|t| t.timestamp_millis());
    db.with(|c| {
        c.execute(
            "INSERT INTO usage_snapshots (account_id, ts, status, five_hour_pct, five_hour_resets_at,
             seven_day_pct, seven_day_resets_at, cost_usd) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                account_id.to_string(),
                now_ms(),
                status,
                usage.five_hour_pct,
                ms(usage.five_hour_resets_at),
                usage.seven_day_pct,
                ms(usage.seven_day_resets_at),
                cost_usd
            ],
        )
    })?;
    Ok(())
}

/// One day in milliseconds.
const DAY_MS: i64 = 86_400_000;

/// The snapshot columns, in the order `snapshot` reads them.
const COLUMNS: &str =
    "ts, status, five_hour_pct, five_hour_resets_at, seven_day_pct, seven_day_resets_at, cost_usd";

/// Maps a row of `SELECT {COLUMNS}`.
fn snapshot(r: &rusqlite::Row) -> rusqlite::Result<UsageSnapshot> {
    let time = |v: Option<i64>| v.and_then(|ms| Utc.timestamp_millis_opt(ms).single());
    Ok(UsageSnapshot {
        ts: r.get(0)?,
        status: r.get(1)?,
        usage: UsageInfo {
            five_hour_pct: r.get(2)?,
            five_hour_resets_at: time(r.get(3)?),
            seven_day_pct: r.get(4)?,
            seven_day_resets_at: time(r.get(5)?),
        },
        cost_usd: r.get(6)?,
    })
}

/// The newest reading for an account, if any.
pub fn latest(db: &Db, account_id: Uuid) -> Result<Option<UsageSnapshot>, StorageError> {
    db.with(|c| {
        c.query_row(
            &format!(
                "SELECT {COLUMNS} FROM usage_snapshots WHERE account_id = ?1
                 ORDER BY ts DESC, rowid DESC LIMIT 1"
            ),
            [account_id.to_string()],
            snapshot,
        )
        .optional()
    })
}

/// What the limits screen needs for one account.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountUsage {
    pub account_id: Uuid,
    /// Readings of the last 8 days (a weekly window plus margin), oldest first.
    pub snapshots: Vec<UsageSnapshot>,
    /// API cost equivalent of the account's turns since `since`, in dollars.
    pub cost_usd: f64,
}

/// Every account's recent readings and its turn cost since `since_ms`.
pub fn history(db: &Db, since_ms: i64) -> Result<Vec<AccountUsage>, StorageError> {
    db.with(|c| {
        let ids: Vec<String> = c
            .prepare("SELECT id FROM accounts ORDER BY created_at")?
            .query_map([], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        let mut snaps = c.prepare(&format!(
            "SELECT {COLUMNS} FROM usage_snapshots WHERE account_id = ?1 AND ts >= ?2
             ORDER BY ts, rowid"
        ))?;
        // Turn ends are stored messages; the session says whose account ran them.
        let mut cost = c.prepare(
            "SELECT COALESCE(SUM(json_extract(m.payload_json, '$.cost_usd')), 0)
             FROM messages m JOIN sessions s ON s.id = m.session_id
             WHERE s.account_id = ?1 AND m.kind = 'turn_end' AND m.created_at >= ?2",
        )?;
        let week_ago = now_ms() - 8 * DAY_MS;
        ids.into_iter()
            .map(|id| {
                Ok(AccountUsage {
                    snapshots: snaps
                        .query_map(params![id, week_ago], snapshot)?
                        .collect::<Result<_, _>>()?,
                    cost_usd: cost.query_row(params![id, since_ms], |r| r.get(0))?,
                    account_id: Uuid::parse_str(&id).unwrap_or_default(),
                })
            })
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::ClientKind;
    use crate::storage::test_db;

    #[test]
    fn usage_latest_is_newest() {
        let (_d, db) = test_db();
        let a = crate::accounts::create(&db, ClientKind::Claude, "W", "#fff", None).unwrap();
        assert_eq!(latest(&db, a.id).unwrap(), None);
        let old = UsageInfo {
            five_hour_pct: Some(10.0),
            ..Default::default()
        };
        let reset = Utc.timestamp_millis_opt(1_800_000_000_000).unwrap();
        let new = UsageInfo {
            five_hour_pct: Some(31.0),
            five_hour_resets_at: Some(reset),
            ..Default::default()
        };
        record(&db, a.id, &old, Some("allowed"), None).unwrap();
        record(&db, a.id, &new, Some("allowed_warning"), Some(0.04)).unwrap();
        let got = latest(&db, a.id).unwrap().unwrap();
        assert_eq!(got.usage, new);
        assert_eq!(got.status.as_deref(), Some("allowed_warning"));
        assert_eq!(got.cost_usd, Some(0.04));
    }

    #[test]
    fn history_has_window_snapshots_and_cost_since() {
        use crate::events::AgentEvent;
        use crate::sessions::{fixture::session, messages};
        let (_d, db) = test_db();
        let (s1, s2) = (session(&db), session(&db));
        let at = |pct| UsageInfo {
            five_hour_pct: Some(pct),
            ..Default::default()
        };
        record(&db, s1.account_id, &at(10.0), None, None).unwrap();
        record(&db, s1.account_id, &at(20.0), None, None).unwrap();
        // Nine days old: outside the weekly window.
        db.with(|c| {
            c.execute(
                "INSERT INTO usage_snapshots (account_id, ts, five_hour_pct) VALUES (?1, ?2, 99)",
                params![s1.account_id.to_string(), now_ms() - 9 * DAY_MS],
            )
        })
        .unwrap();
        let turn = |cost| AgentEvent::TurnEnd {
            cost_usd: Some(cost),
            is_error: false,
            duration_ms: None,
            context_tokens: None,
            context_window: None,
        };
        messages::append(&db, s1.id, "assistant", &turn(0.5)).unwrap();
        messages::append(&db, s1.id, "assistant", &turn(0.25)).unwrap();
        messages::append(&db, s2.id, "assistant", &turn(1.0)).unwrap();
        let since = now_ms() - 1000;
        // The first turn happened before `since`.
        db.with(|c| {
            c.execute(
                "UPDATE messages SET created_at = ?1 WHERE seq = 1 AND session_id = ?2",
                params![since - 1, s1.id.to_string()],
            )
        })
        .unwrap();

        let got = history(&db, since).unwrap();
        let one = got.iter().find(|a| a.account_id == s1.account_id).unwrap();
        let two = got.iter().find(|a| a.account_id == s2.account_id).unwrap();
        let pcts: Vec<_> = one
            .snapshots
            .iter()
            .map(|s| s.usage.five_hour_pct)
            .collect();
        assert_eq!(pcts, [Some(10.0), Some(20.0)]);
        assert!((one.cost_usd - 0.25).abs() < 1e-9);
        assert!(two.snapshots.is_empty());
        assert!((two.cost_usd - 1.0).abs() < 1e-9);
    }
}
