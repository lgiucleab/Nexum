//! End-to-end encrypted sync (phase 3). `crypto` holds the hybrid
//! post-quantum primitives every other sync piece builds on; `keys` holds the
//! per-epoch sync keys, the signed device trust list and key handouts;
//! `outbox` captures local changes waiting to be pushed; `records` turns
//! local rows into record bodies and applies remote records locally;
//! `transport` is the server interface and its Supabase client, and
//! `fake_server` (tests and the `fake-sync` feature) the same rules in memory;
//! `engine` pushes, pulls and applies, and `realtime` is the "pull now" socket.

pub mod crypto;
pub mod engine;
#[cfg(any(test, feature = "fake-sync"))]
pub mod fake_server;
pub mod keys;
pub mod outbox;
pub mod realtime;
pub mod records;
pub mod transport;

use crate::storage::StorageError;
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
    /// The build has no Clerk/Supabase identifiers (`sync.toml` is empty).
    #[error("sync is not configured in this build")]
    NotConfigured,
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
