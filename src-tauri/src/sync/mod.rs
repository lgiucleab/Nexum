//! End-to-end encrypted sync (phase 3). `crypto` holds the hybrid
//! post-quantum primitives every other sync piece builds on; `keys` holds the
//! per-epoch sync keys, the signed device trust list and key handouts;
//! `outbox` captures local changes waiting to be pushed; `records` turns
//! local rows into record bodies and applies remote records locally;
//! `transport` is the server interface and its Cloudflare client, and
//! `fake_server` (tests and the `fake-sync` feature) the same rules in memory;
//! `engine` pushes, pulls and applies, and `realtime` is the "pull now" socket.
//! `devices` holds setup, pairing, recovery and removal; `merge` the
//! first-join merge. `auth` signs in to the Nexum account (Better Auth) and `commands` exposes sync
//! to the frontend. `secret_*` read and write the `sync_secrets` table.

pub mod auth;
pub mod billing;
pub mod commands;
pub mod crypto;
pub mod devices;
pub mod engine;
#[cfg(any(test, feature = "fake-sync"))]
pub mod fake_server;
pub mod keys;
pub mod merge;
pub mod names;
pub mod outbox;
pub mod realtime;
pub mod records;
pub mod transport;

use crate::storage::{Db, StorageError};
use rusqlite::OptionalExtension;
use uuid::Uuid;

/// Errors from the sync engine. Variants are added as the pieces that raise
/// them land (network, trust and server errors come with the push/pull loop).
#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error(transparent)]
    Storage(#[from] StorageError),
    /// Input this code (or the server, HTTP 400) can't handle: e.g. a trust
    /// list sent to `records::apply`, a live record with no body, or
    /// handouts that don't match the epoch or repeat a device.
    #[error("invalid: {0}")]
    Invalid(String),
    /// The local row behind an outbox entry no longer exists.
    #[error("record {0} not found")]
    Missing(Uuid),
    /// The server couldn't be reached (or the reply was cut off).
    #[error("network error: {0}")]
    Network(String),
    /// The server refused or failed a call for a reason other than below.
    #[error("server error: {0}")]
    Server(String),
    /// A compare-and-swap or state check lost (trust list version, epoch,
    /// pairing state): re-read and retry.
    #[error("conflict: {0}")]
    Conflict(String),
    /// The session token was missing, expired or refused.
    #[error("not signed in to sync")]
    Unauthorized,
    /// The user's synced data was wiped (from another device) since the
    /// generation this device knows: stop syncing, never re-upload silently.
    #[error("synced data was deleted from another device")]
    Wiped,
    /// The server is at an epoch this device holds no handout for: it was
    /// removed from the trust list and can no longer write.
    #[error("this device was removed from sync")]
    Removed,
    /// A pulled record failed to decrypt under its epoch key: the server (or
    /// someone else) changed it. Nothing from that page is applied.
    #[error("a synced record failed its integrity check")]
    Untrusted,
    /// The build has no sync server configured (`sync.toml` is empty).
    #[error("sync is not configured in this build")]
    NotConfigured,
    /// Browser sign-in didn't finish: cancelled, timed out, wrong `state`, or
    /// the code was refused.
    #[error("sign-in failed: {0}")]
    SignInFailed(String),
    /// The Nexum account was deleted (here or from another computer): the
    /// server refuses every call with 401 `account deleted`.
    #[error("the Nexum account was deleted")]
    AccountDeleted,
    /// The user cancelled the sign-in from the app.
    #[error("sign-in was cancelled")]
    Cancelled,
    /// The typed recovery key (or its last group) is not this account's.
    #[error("wrong recovery key")]
    WrongRecoveryKey,
    /// Email sign-in refused: the error code to show (`sync.bad_code`,
    /// `sync.code_expired`, `sync.too_many_tries`, `sync.bad_email`,
    /// `sync.email_failed`).
    #[error("email sign-in refused: {0}")]
    EmailCode(&'static str),
    /// The joining device's revealed keys don't match its commitment.
    #[error("the pairing code doesn't match")]
    CodeMismatch,
    /// Sync needs Nexum Pro (HTTP 402): sync pauses until the user subscribes.
    #[error("sync needs Nexum Pro")]
    ProRequired,
    /// The server has no Stripe account configured yet (HTTP 503).
    #[error("payments are not set up on the server")]
    BillingNotSetUp,
}

impl SyncError {
    /// The error code the frontend translates (`errors.<code>`).
    pub fn code(&self) -> &'static str {
        match self {
            Self::Storage(e) => e.code(),
            Self::Network(_) => "sync.network",
            Self::Unauthorized => "sync.signed_out",
            Self::Wiped => "sync.wiped",
            Self::Removed => "sync.removed",
            Self::Untrusted => "sync.untrusted",
            Self::NotConfigured => "sync.disabled",
            Self::SignInFailed(_) => "sync.sign_in_failed",
            Self::Cancelled => "sync.cancelled",
            Self::AccountDeleted => "sync.account_deleted",
            Self::WrongRecoveryKey => "sync.wrong_recovery_key",
            Self::CodeMismatch => "sync.code_mismatch",
            Self::ProRequired => "sync.pro_required",
            Self::BillingNotSetUp => "sync.billing_not_set_up",
            Self::EmailCode(code) => code,
            Self::Invalid(_) | Self::Missing(_) | Self::Server(_) | Self::Conflict(_) => {
                "sync.server"
            }
        }
    }
}

/// Reads secret `name` from `sync_secrets`.
pub fn secret_get(db: &Db, name: &str) -> Result<Option<Vec<u8>>, SyncError> {
    Ok(db.with(|c| {
        c.query_row(
            "SELECT value FROM sync_secrets WHERE name = ?1",
            [name],
            |r| r.get(0),
        )
        .optional()
    })?)
}

/// Writes (or replaces) secret `name`.
pub fn secret_put(db: &Db, name: &str, value: &[u8]) -> Result<(), SyncError> {
    db.with(|c| {
        c.execute(
            "INSERT OR REPLACE INTO sync_secrets (name, value) VALUES (?1, ?2)",
            rusqlite::params![name, value],
        )
    })?;
    Ok(())
}

/// Deletes secret `name` (no error if it is absent).
pub fn secret_delete(db: &Db, name: &str) -> Result<(), SyncError> {
    db.with(|c| c.execute("DELETE FROM sync_secrets WHERE name = ?1", [name]))?;
    Ok(())
}

impl From<rusqlite::Error> for SyncError {
    /// SQL errors are storage errors.
    fn from(e: rusqlite::Error) -> Self {
        Self::Storage(e.into())
    }
}

impl From<std::io::Error> for SyncError {
    /// File errors (making an account folder) are storage errors.
    fn from(e: std::io::Error) -> Self {
        Self::Storage(e.into())
    }
}
