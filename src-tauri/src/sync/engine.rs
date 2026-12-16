//! The sync engine: pushes the outbox, pulls remote changes and applies them.
//!
//! - **Push** reads the outbox in batches of `PUSH_MAX`, encodes each record's
//!   current state, seals it under the newest epoch key (so a queued change is
//!   always re-encrypted under the newest key) and removes outbox rows only
//!   for ids the server accepted. A refusal under an older epoch fetches this
//!   device's handouts and retries once; no handout for the current epoch
//!   means the device was removed.
//! - **Pull** reads pages of `PULL_MAX` after the stored cursor, opens every
//!   record, and applies the page and the cursor advance in one transaction.
//!   A generation other than the stored one means the synced data was wiped
//!   elsewhere: nothing is applied and sync stops.
//! - **Run** is the loop around both, driven by `Signal`s (start, focus, local
//!   change, Realtime ping) and a slow poll.
//!
//! Nothing here logs tokens or plaintext.

use std::collections::{BTreeSet, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, params};
use tokio::sync::mpsc;
use uuid::Uuid;

use super::SyncError;
use super::crypto::{KemKeyPair, SignKeyPair, open, seal};
use super::keys::{EpochKeys, Handout, TrustPin, VerifiedTrust, accept_handout};
use super::outbox::RecordKind;
use super::records::{self, Body, RemoteRecord, record_aad};
use super::transport::{PULL_MAX, PUSH_MAX, SyncTransport};
use crate::storage::{self, Db, enum_from};

/// How often the loop pulls when no signal arrives (Realtime down or quiet).
pub const POLL: Duration = Duration::from_secs(120);
/// Clock difference with the server above which the user is warned.
pub const SKEW_WARN_MS: i64 = 5 * 60 * 1000;

/// Set once the clock-skew warning was shown, so it shows once per process.
static SKEW_WARNED: AtomicBool = AtomicBool::new(false);

/// Everything secret this device holds for sync. Task 9 loads it.
pub struct DeviceKeys {
    /// This device's id in the trust list.
    pub device_id: Uuid,
    /// Opens handouts addressed to this device.
    pub kem: KemKeyPair,
    /// Signs trust entries and handouts.
    pub sign: SignKeyPair,
    /// One key per epoch this device was handed.
    pub epochs: EpochKeys,
    /// The verified trust list, which handout signers are checked against.
    pub trust: VerifiedTrust,
    /// The pinned trust history.
    pub pin: TrustPin,
}

/// Shared slot for the device keys; the engine does nothing while it is `None`.
pub type KeyHandle = Arc<RwLock<Option<DeviceKeys>>>;

/// Why the loop should sync now. Every signal does the same (push, then
/// pull); the variants say where it came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    /// The app started or sync was turned on.
    Start,
    /// The window got focus.
    Focus,
    /// A local change was queued.
    LocalChange,
    /// Realtime said another device pushed.
    RealtimePing,
    /// The slow poll fired.
    Poll,
}

/// Non-fatal problems the UI should show.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Warning {
    /// This device's clock is more than 5 minutes off the server's.
    ClockSkew,
}

/// Where the engine reports to (Tauri events in the app).
pub trait SyncSink: Send + Sync {
    /// `pushed` of `total` queued records are on the server.
    fn progress(&self, pushed: usize, total: usize);
    /// A non-fatal warning.
    fn warning(&self, w: Warning);
    /// A sync cycle failed.
    fn error(&self, e: &SyncError);
    /// Remote changes were applied; the UI should reload.
    fn changed(&self);
    /// A whole cycle (push and pull) succeeded.
    fn synced(&self) {}
}

/// One event a `RecordingSink` saw.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SinkEvent {
    Progress {
        pushed: usize,
        total: usize,
    },
    Warning(Warning),
    /// The error's message.
    Error(String),
    Changed,
}

/// A sink that keeps every event in order, for tests.
#[derive(Default)]
pub struct RecordingSink {
    /// Events seen so far.
    pub events: Mutex<Vec<SinkEvent>>,
}

impl SyncSink for RecordingSink {
    /// Records a progress event.
    fn progress(&self, pushed: usize, total: usize) {
        self.events
            .lock()
            .unwrap()
            .push(SinkEvent::Progress { pushed, total });
    }
    /// Records a warning.
    fn warning(&self, w: Warning) {
        self.events.lock().unwrap().push(SinkEvent::Warning(w));
    }
    /// Records an error's message.
    fn error(&self, e: &SyncError) {
        self.events
            .lock()
            .unwrap()
            .push(SinkEvent::Error(e.to_string()));
    }
    /// Records a change notice.
    fn changed(&self) {
        self.events.lock().unwrap().push(SinkEvent::Changed);
    }
}

/// What `push_once` did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PushReport {
    /// Records the server accepted.
    pub pushed: usize,
    /// Push calls made.
    pub batches: usize,
}

/// What `pull_once` did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PullReport {
    /// Records applied (including unchanged and parked ones).
    pub applied: usize,
    /// Pages read.
    pub pages: usize,
}

/// What `seal_batch` returns: the epoch, the sealed records with their rows,
/// and the rows with nothing to send.
type SealedBatch<'a> = (u32, Vec<(&'a Queued, RemoteRecord)>, Vec<&'a Queued>);

/// What `fetch_handouts` found for the wanted epoch.
enum Handed {
    /// Its key is held now.
    Held,
    /// No handout for it is addressed to this device.
    Missing,
    /// A handout exists but failed its checks, even with a fresh trust list.
    Unverified,
}

/// One pulled record after `open_all`.
enum Opened {
    /// Decrypted and parsed.
    Body(Body),
    /// No key for its epoch.
    NoKey,
    /// Decrypted, but the body is JSON this version can't read.
    Unreadable,
}

/// One outbox row.
struct Queued {
    id: Uuid,
    kind: RecordKind,
    deleted: bool,
    queued_at: i64,
}

/// The sync engine for one signed-in user and one local database.
pub struct Engine {
    db: Arc<Db>,
    /// Where a pulled account's folder is made.
    data_dir: PathBuf,
    transport: Arc<dyn SyncTransport>,
    keys: KeyHandle,
    sink: Arc<dyn SyncSink>,
}

impl Engine {
    /// An engine over `db`, talking to `transport` with the keys in `keys`.
    pub fn new(
        db: Arc<Db>,
        data_dir: PathBuf,
        transport: Arc<dyn SyncTransport>,
        keys: KeyHandle,
        sink: Arc<dyn SyncSink>,
    ) -> Self {
        Self {
            db,
            data_dir,
            transport,
            keys,
            sink,
        }
    }

    /// Syncs on every signal until the channel closes (`Ok`) or the data was
    /// wiped, this device removed or the account deleted (`Err`). Other
    /// errors are reported to the sink and the loop waits for the next signal.
    /// A deleted account is not reported here: the caller forgets the account
    /// locally first, then reports it, so the UI never sees it half done. A failed push still pulls,
    /// so a push problem never stops this device from receiving changes.
    pub async fn run(&self, signals: &mut mpsc::Receiver<Signal>) -> Result<(), SyncError> {
        loop {
            // shortcut: polls every 120 s whether or not Realtime is up (an
            // empty pull is cheap); track the socket state if that matters.
            if let Ok(None) = tokio::time::timeout(POLL, signals.recv()).await {
                return Ok(());
            }
            // Coalesce a burst (say, many local changes) into one cycle.
            while signals.try_recv().is_ok() {}
            let pushed = self.push_once().await.map(|_| ());
            let mut ok = true;
            for result in [pushed, self.pull_once().await.map(|_| ())] {
                if let Err(e) = result {
                    ok = false;
                    if matches!(e, SyncError::AccountDeleted) {
                        return Err(e);
                    }
                    self.sink.error(&e);
                    if matches!(
                        e,
                        SyncError::Wiped | SyncError::Removed | SyncError::ProRequired
                    ) {
                        return Err(e);
                    }
                }
            }
            if ok && self.device_id().is_some() {
                self.sink.synced();
            }
        }
    }

    /// Pushes the whole outbox, batch by batch.
    pub async fn push_once(&self) -> Result<PushReport, SyncError> {
        let Some(me) = self.device_id() else {
            return Ok(PushReport::default());
        };
        let total = self.db.with(|c| {
            c.query_row("SELECT count(*) FROM sync_outbox", [], |r| {
                r.get::<_, i64>(0)
            })
        })? as usize;
        let mut report = PushReport::default();
        if total == 0 {
            return Ok(report);
        }
        let generation = self.generation().await?;
        // Keyset position, so rows that stay queued (refused) are not re-read
        // forever within one call.
        let mut after = (i64::MIN, String::new());
        let mut retried = false;
        loop {
            let rows = self.db.with(|c| read_outbox(c, &after))?;
            let Some(last) = rows.last() else { break };
            let next = (last.queued_at, last.id.to_string());
            let (epoch, sealed, nothing_to_send) = self.seal_batch(me, &rows)?;
            self.db.tx(|c| dequeue(c, &nothing_to_send))?;
            if sealed.is_empty() {
                after = next;
                continue;
            }
            let records: Vec<RemoteRecord> = sealed.iter().map(|(_, r)| r.clone()).collect();
            let result = self.transport.push(generation, &records).await?;
            self.check_skew(result.now);
            let accepted: HashSet<Uuid> = result.accepted.into_iter().collect();
            let (done, refused): (Vec<&Queued>, Vec<&Queued>) = sealed
                .iter()
                .map(|(q, _)| q)
                .partition(|q| accepted.contains(&q.id));
            // Removed only after the reply, so a lost reply resends; the
            // server treats a resend with the same `updated_at` as a no-op.
            self.db.tx(|c| dequeue(c, &done))?;
            report.pushed += done.len();
            report.batches += 1;
            self.sink.progress(report.pushed, total);
            if !refused.is_empty() {
                let current = self.transport.state().await?.current_epoch;
                if current > epoch {
                    if !retried {
                        match self.fetch_handouts(current).await? {
                            Handed::Held => {}
                            Handed::Missing => return Err(SyncError::Removed),
                            Handed::Unverified => return Err(SyncError::Untrusted),
                        }
                        retried = true;
                        // Re-read the same window: the refused rows are still
                        // queued and now seal under the new epoch.
                        continue;
                    }
                } else if current == epoch {
                    // Same epoch: refused by last-writer-wins or a final
                    // deletion. Every local stamp is after the version it
                    // replaces (`storage::stamp_after`), so this only happens
                    // when another device wrote the record later (or deleted
                    // it); that write got a newer change number, so it comes
                    // back by pull and the local edit is rightly dropped.
                    self.db.tx(|c| dequeue(c, &refused))?;
                }
            }
            after = next;
        }
        Ok(report)
    }

    /// Pulls and applies everything after the stored cursor.
    pub async fn pull_once(&self) -> Result<PullReport, SyncError> {
        if self.device_id().is_none() {
            return Ok(PullReport::default());
        }
        let mut report = PullReport::default();
        loop {
            let (stored, cursor) = self
                .db
                .with(|c| Ok((state_i64(c, "generation")?, state_i64(c, "cursor")?)))?;
            let page = self.transport.pull(cursor.unwrap_or(0), PULL_MAX).await?;
            if stored.is_some_and(|g| g != page.generation) {
                return Err(SyncError::Wiped);
            }
            report.pages += 1;
            let full = page.records.len() == PULL_MAX as usize;
            let opened = self.open_all(page.records).await?;
            report.applied += self.in_tx(|c| {
                let n = self.apply_all(c, opened)?;
                records::retry_orphans(c, &self.data_dir)?;
                set_state(c, "cursor", page.cursor)?;
                set_state(c, "generation", page.generation)?;
                Ok(n)
            })?;
            if !full {
                break;
            }
        }
        report.applied += self.retry_no_epoch().await?;
        if report.applied > 0 {
            self.sink.changed();
        }
        Ok(report)
    }

    /// This device's id, or `None` while keys aren't loaded.
    fn device_id(&self) -> Option<Uuid> {
        self.read_keys().as_ref().map(|k| k.device_id)
    }

    /// Read access to the keys (a poisoned lock still holds valid keys).
    fn read_keys(&self) -> std::sync::RwLockReadGuard<'_, Option<DeviceKeys>> {
        self.keys.read().unwrap_or_else(|p| p.into_inner())
    }

    /// The stored wipe generation; on first use, the server's, stored.
    async fn generation(&self) -> Result<i64, SyncError> {
        if let Some(g) = self.db.with(|c| state_i64(c, "generation"))? {
            return Ok(g);
        }
        let g = self.transport.state().await?.generation;
        self.db.with(|c| set_state(c, "generation", g))?;
        Ok(g)
    }

    /// Encodes and seals `rows` under the newest epoch. Returns the epoch, the
    /// sealed records with their rows, and rows with nothing to send (the row
    /// is gone, or a kind that is never queued). A row that fails to encode
    /// is reported to the sink and left queued, so it can't block the rest.
    fn seal_batch<'a>(&self, me: Uuid, rows: &'a [Queued]) -> Result<SealedBatch<'a>, SyncError> {
        // Bodies first, keys after: the database and key locks are never held
        // together, so they can't deadlock.
        let mut bodies = Vec::new();
        let mut skip = Vec::new();
        self.db.with(|c| {
            for q in rows {
                let body = match (q.kind, q.deleted) {
                    (RecordKind::Unknown, _) => None,
                    // The deletion time is when the marker was queued.
                    (kind, true) => Some(Ok(records::encode_deleted(kind, q.queued_at))),
                    (kind, false) => match records::encode(c, q.id, kind, me) {
                        Err(SyncError::Missing(_)) => None,
                        other => Some(other),
                    },
                };
                match body {
                    Some(Ok(b)) => bodies.push((q, b)),
                    Some(Err(e)) => self.sink.error(&e),
                    None => skip.push(q),
                }
            }
            Ok(())
        })?;
        let keys = self.read_keys();
        let (epoch, key) = keys
            .as_ref()
            .and_then(|k| k.epochs.current())
            .ok_or(SyncError::Removed)?;
        let mut sealed = Vec::with_capacity(bodies.len());
        for (q, body) in bodies {
            let plain = serde_json::to_vec(&body).expect("record body serializes");
            sealed.push((
                q,
                RemoteRecord {
                    id: q.id,
                    epoch,
                    updated_at: body.updated_at,
                    deleted: body.deleted,
                    sealed: seal(key, &record_aad(q.id, epoch), &plain),
                },
            ));
        }
        Ok((epoch, sealed, skip))
    }

    /// Fetches this device's handouts and accepts those for epochs it lacks.
    /// If one fails the signer check, the trust list may just be stale (a
    /// device paired since): it is re-read from the server, verified against
    /// the pinned root and history, and the handouts are tried again.
    /// Handouts that still fail are ignored (the server can withhold keys but
    /// not plant one).
    async fn fetch_handouts(&self, epoch: u32) -> Result<Handed, SyncError> {
        let Some(me) = self.device_id() else {
            return Ok(Handed::Missing);
        };
        let handouts: Vec<Handout> = self
            .transport
            .handouts(me)
            .await?
            .into_iter()
            .filter(|h| h.device == me)
            .collect();
        if self.accept_handouts(&handouts) {
            self.refresh_trust().await?;
            self.accept_handouts(&handouts);
        }
        let held = self
            .read_keys()
            .as_ref()
            .is_some_and(|k| k.epochs.get(epoch).is_ok());
        Ok(if held {
            Handed::Held
        } else if handouts.iter().any(|h| h.epoch == epoch) {
            Handed::Unverified
        } else {
            Handed::Missing
        })
    }

    /// Accepts the handouts for epochs not yet held. Returns whether any
    /// failed its check.
    fn accept_handouts(&self, handouts: &[Handout]) -> bool {
        let mut guard = self.keys.write().unwrap_or_else(|p| p.into_inner());
        let Some(k) = guard.as_mut() else {
            return false;
        };
        let mut failed = false;
        for h in handouts {
            if k.epochs.get(h.epoch).is_ok() {
                continue;
            }
            match accept_handout(h, &k.trust, &k.kem) {
                Ok((e, key)) => k.epochs.insert(e, key),
                Err(_) => failed = true,
            }
        }
        failed
    }

    /// Re-reads the trust list from the server and, if it verifies against
    /// the root and extends the pinned history, makes it the trust and pin.
    /// A list that is older or forked is `Untrusted`.
    async fn refresh_trust(&self) -> Result<(), SyncError> {
        let Some(list) = self.transport.trust_get().await? else {
            return Ok(());
        };
        let mut guard = self.keys.write().unwrap_or_else(|p| p.into_inner());
        let Some(k) = guard.as_mut() else {
            return Ok(());
        };
        list.check_extends(&k.pin)
            .map_err(|_| SyncError::Untrusted)?;
        let root = k.trust.recovery().sign.clone();
        k.trust = list.verify(&root).map_err(|_| SyncError::Untrusted)?;
        k.pin = list.pin();
        Ok(())
    }

    /// Opens every record. A record whose epoch key is missing (even after
    /// fetching handouts) is `NoKey`, to be parked. A record that fails to
    /// decrypt is `Untrusted`; one that decrypts to JSON this version can't
    /// read is `Unreadable`, to be parked as unknown (kept, never fatal).
    async fn open_all(
        &self,
        remote: Vec<RemoteRecord>,
    ) -> Result<Vec<(RemoteRecord, Opened)>, SyncError> {
        let missing: BTreeSet<u32> = {
            let keys = self.read_keys();
            let Some(k) = keys.as_ref() else {
                return Ok(Vec::new());
            };
            remote
                .iter()
                .map(|r| r.epoch)
                .filter(|e| k.epochs.get(*e).is_err())
                .collect()
        };
        for e in missing {
            self.fetch_handouts(e).await?;
        }
        let keys = self.read_keys();
        let Some(k) = keys.as_ref() else {
            return Ok(Vec::new());
        };
        let mut out = Vec::with_capacity(remote.len());
        for r in remote {
            let Ok(key) = k.epochs.get(r.epoch) else {
                out.push((r, Opened::NoKey));
                continue;
            };
            let plain = open(key, &record_aad(r.id, r.epoch), &r.sealed)
                .map_err(|_| SyncError::Untrusted)?;
            let opened = match serde_json::from_slice::<Body>(&plain) {
                Ok(body) => Opened::Body(body),
                Err(_) => Opened::Unreadable,
            };
            out.push((r, opened));
        }
        Ok(out)
    }

    /// Applies opened records. Those with no key are parked as
    /// `noepoch:<id>` (the record), unreadable ones as `unknown:<id>` (the
    /// record, still sealed, with a null body). A record `apply` refuses as
    /// invalid (a header that disagrees with its body) is skipped so one bad
    /// row can't stall sync.
    fn apply_all(
        &self,
        c: &Connection,
        opened: Vec<(RemoteRecord, Opened)>,
    ) -> Result<usize, SyncError> {
        let mut n = 0;
        for (remote, opened) in opened {
            let key = format!("noepoch:{}", remote.id);
            let body = match opened {
                Opened::Body(body) => body,
                Opened::NoKey => {
                    let value = serde_json::to_string(&remote).expect("record serializes");
                    put_state(c, &key, &value)?;
                    continue;
                }
                Opened::Unreadable => {
                    c.execute("DELETE FROM sync_state WHERE key = ?1", [&key])?;
                    let value = serde_json::json!({ "remote": remote, "body": null });
                    put_state(c, &format!("unknown:{}", remote.id), &value.to_string())?;
                    n += 1;
                    continue;
                }
            };
            c.execute("DELETE FROM sync_state WHERE key = ?1", [&key])?;
            match records::apply(c, &self.data_dir, remote, body) {
                Ok(_) => n += 1,
                Err(SyncError::Invalid(_)) => {}
                Err(e) => return Err(e),
            }
        }
        Ok(n)
    }

    /// Re-applies records parked for a missing epoch key once it arrives.
    async fn retry_no_epoch(&self) -> Result<usize, SyncError> {
        let parked: Vec<RemoteRecord> = self.db.with(|c| {
            let mut st = c.prepare("SELECT value FROM sync_state WHERE key LIKE 'noepoch:%'")?;
            let rows = st.query_map([], |r| r.get::<_, String>(0))?;
            Ok(rows
                .filter_map(|v| v.ok().and_then(|v| serde_json::from_str(&v).ok()))
                .collect())
        })?;
        if parked.is_empty() {
            return Ok(0);
        }
        let opened: Vec<_> = self
            .open_all(parked)
            .await?
            .into_iter()
            .filter(|(_, o)| !matches!(o, Opened::NoKey))
            .collect();
        if opened.is_empty() {
            return Ok(0);
        }
        self.in_tx(|c| {
            let n = self.apply_all(c, opened)?;
            records::retry_orphans(c, &self.data_dir)?;
            Ok(n)
        })
    }

    /// Runs `f` in one transaction, rolled back if it fails.
    fn in_tx<T>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, SyncError>,
    ) -> Result<T, SyncError> {
        self.db.with(|c| {
            let tx = c.unchecked_transaction()?;
            match f(&tx) {
                Ok(v) => {
                    tx.commit()?;
                    Ok(Ok(v))
                }
                // Dropping `tx` rolls it back.
                Err(e) => Ok(Err(e)),
            }
        })?
    }

    /// Compares the server's clock with this one. Beyond 5 minutes it warns
    /// once per process and, if the server is ahead, makes new stamps follow
    /// the server's time. Within 5 minutes the offset is cleared again, so a
    /// clock fixed later (NTP) stops being shifted.
    fn check_skew(&self, server_now: i64) {
        let skew = server_now - chrono::Utc::now().timestamp_millis();
        if skew.abs() <= SKEW_WARN_MS {
            storage::set_clock_offset(0);
            return;
        }
        // Negative (server behind) clamps to 0: local time is already later.
        storage::set_clock_offset(skew);
        if !SKEW_WARNED.swap(true, Ordering::SeqCst) {
            self.sink.warning(Warning::ClockSkew);
        }
    }
}

/// Up to `PUSH_MAX` outbox rows after `after` (queued_at, record id).
fn read_outbox(c: &Connection, after: &(i64, String)) -> rusqlite::Result<Vec<Queued>> {
    let mut st = c.prepare(
        "SELECT record_id, kind, deleted, queued_at FROM sync_outbox
         WHERE (queued_at, record_id) > (?1, ?2)
         ORDER BY queued_at, record_id LIMIT ?3",
    )?;
    st.query_map(params![after.0, after.1, PUSH_MAX as i64], |r| {
        Ok(Queued {
            id: storage::uuid_from(&r.get::<_, String>(0)?)?,
            kind: enum_from(&r.get::<_, String>(1)?)?,
            deleted: r.get(2)?,
            queued_at: r.get(3)?,
        })
    })?
    .collect()
}

/// Removes outbox rows, each only if it wasn't re-queued since it was read
/// (a newer `queued_at` means a newer change that still has to go out).
fn dequeue(c: &Connection, rows: &[&Queued]) -> rusqlite::Result<()> {
    let mut st = c.prepare("DELETE FROM sync_outbox WHERE record_id = ?1 AND queued_at = ?2")?;
    for q in rows {
        st.execute(params![q.id.to_string(), q.queued_at])?;
    }
    Ok(())
}

/// An integer `sync_state` value.
fn state_i64(c: &Connection, key: &str) -> rusqlite::Result<Option<i64>> {
    let v: Option<String> = c
        .query_row("SELECT value FROM sync_state WHERE key = ?1", [key], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(v.and_then(|v| v.parse().ok()))
}

/// Stores an integer `sync_state` value.
fn set_state(c: &Connection, key: &str, value: i64) -> rusqlite::Result<()> {
    put_state(c, key, &value.to_string())
}

/// Stores a `sync_state` value.
fn put_state(c: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    c.execute(
        "INSERT INTO sync_state (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}
