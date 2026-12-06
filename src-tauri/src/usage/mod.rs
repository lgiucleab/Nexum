//! Usage snapshots: the limits each account's CLI last reported. Limits only
//! arrive with a turn, so the UI shows the latest snapshot and its age.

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

/// The newest reading for an account, if any.
pub fn latest(db: &Db, account_id: Uuid) -> Result<Option<UsageSnapshot>, StorageError> {
    let time = |v: Option<i64>| v.and_then(|ms| Utc.timestamp_millis_opt(ms).single());
    db.with(|c| {
        c.query_row(
            "SELECT ts, status, five_hour_pct, five_hour_resets_at, seven_day_pct, seven_day_resets_at, cost_usd
             FROM usage_snapshots WHERE account_id = ?1 ORDER BY ts DESC, rowid DESC LIMIT 1",
            [account_id.to_string()],
            |r| {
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
            },
        )
        .optional()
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
}
