//! End-to-end encrypted sync (phase 3). `crypto` holds the hybrid
//! post-quantum primitives every other sync piece builds on; `keys` holds the
//! per-epoch sync keys, the signed device trust list and key handouts;
//! `outbox` captures local changes waiting to be pushed; `records` turns
//! local rows into record bodies and applies remote records locally.

pub mod crypto;
pub mod keys;
pub mod outbox;
pub mod records;

use crate::storage::StorageError;
use uuid::Uuid;

/// Errors from the sync engine. Variants are added as the pieces that raise
/// them land (network, trust and server errors come with the push/pull loop).
#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error(transparent)]
    Storage(#[from] StorageError),
    /// A record this code can't handle where it was asked to (e.g. a trust
    /// list sent to `records::apply`, or a live record with no body).
    #[error("invalid record: {0}")]
    Invalid(String),
    /// The local row behind an outbox entry no longer exists.
    #[error("record {0} not found")]
    Missing(Uuid),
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
