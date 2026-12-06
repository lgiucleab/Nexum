//! End-to-end encrypted sync (phase 3). `crypto` holds the hybrid
//! post-quantum primitives every other sync piece builds on; `keys` holds the
//! per-epoch sync keys, the signed device trust list and key handouts;
//! `outbox` captures local changes waiting to be pushed.

pub mod crypto;
pub mod keys;
pub mod outbox;
