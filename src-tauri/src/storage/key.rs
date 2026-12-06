//! The database key: Nexum's OWN 32 random bytes, kept in the OS secret store
//! (macOS Keychain, Windows Credential Manager, Linux Secret Service) through
//! the `keyring` crate. This is never a CLI credential, and this is the only
//! file allowed to use the OS secret store (`tests/guard_credentials.rs`).

use super::{Db, StorageError};
use std::path::Path;
use std::sync::Mutex;

/// Service name of Nexum's entry in the OS secret store.
const SERVICE: &str = "io.github.lgiucleab.nexum";
/// Entry name of the database key.
const ENTRY: &str = "database-key";

/// Where the database key lives.
pub trait KeyStore: Send + Sync {
    /// The stored key, or `None` if none was ever stored.
    fn get(&self) -> Result<Option<[u8; 32]>, StorageError>;
    /// Stores `key`, replacing any previous one.
    fn set(&self, key: &[u8; 32]) -> Result<(), StorageError>;
}

/// The OS secret store.
pub struct OsKeyStore;

impl KeyStore for OsKeyStore {
    fn get(&self) -> Result<Option<[u8; 32]>, StorageError> {
        match entry()?.get_password() {
            Ok(hex_key) => {
                let mut key = [0u8; 32];
                hex::decode_to_slice(hex_key.trim(), &mut key)
                    .map_err(|e| unavailable(format!("stored key is malformed: {e}")))?;
                Ok(Some(key))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(unavailable(e)),
        }
    }

    fn set(&self, key: &[u8; 32]) -> Result<(), StorageError> {
        entry()?
            .set_password(&hex::encode(key))
            .map_err(unavailable)
    }
}

/// Nexum's entry in the OS secret store.
fn entry() -> Result<keyring::Entry, StorageError> {
    keyring::Entry::new(SERVICE, ENTRY).map_err(unavailable)
}

/// Wraps any secret-store failure as `KeyUnavailable`.
fn unavailable(e: impl std::fmt::Display) -> StorageError {
    StorageError::KeyUnavailable(e.to_string())
}

/// An in-memory store, for tests.
#[derive(Default)]
pub struct MemoryKeyStore {
    key: Mutex<Option<[u8; 32]>>,
    /// When true, every call fails as if the OS store were unavailable.
    pub broken: bool,
}

impl KeyStore for MemoryKeyStore {
    fn get(&self) -> Result<Option<[u8; 32]>, StorageError> {
        if self.broken {
            return Err(StorageError::KeyUnavailable("store unavailable".into()));
        }
        Ok(*self.key.lock().unwrap())
    }

    fn set(&self, key: &[u8; 32]) -> Result<(), StorageError> {
        if self.broken {
            return Err(StorageError::KeyUnavailable("store unavailable".into()));
        }
        *self.key.lock().unwrap() = Some(*key);
        Ok(())
    }
}

/// Opens the database at `path` with the stored key, creating both on the
/// first run. Never makes a new key for a database that already exists.
pub fn open_or_create(path: &Path, store: &dyn KeyStore) -> Result<Db, StorageError> {
    if let Some(key) = store.get()? {
        return Db::open(path, &key);
    }
    if path.exists() {
        // A database without its key can't be read; a new key would not help
        // and must never replace the old one.
        return Err(unavailable("the database exists but its key is missing"));
    }
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| unavailable(format!("no OS randomness: {e}")))?;
    // Store first: a database whose key was never saved would be lost.
    store.set(&key)?;
    Db::open(path, &key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_open_creates_and_stores_key() {
        let d = tempfile::tempdir().unwrap();
        let store = MemoryKeyStore::default();
        open_or_create(&d.path().join("n.db"), &store).unwrap();
        assert!(store.get().unwrap().is_some());
    }

    #[test]
    fn second_open_reuses_key() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("n.db");
        let store = MemoryKeyStore::default();
        let db = open_or_create(&p, &store).unwrap();
        db.with(|c| {
            c.execute(
                "INSERT INTO projects (id, name, path, created_at) VALUES ('p','p','/p',0)",
                [],
            )
        })
        .unwrap();
        drop(db);
        let db = open_or_create(&p, &store).unwrap();
        let n: i64 = db
            .with(|c| c.query_row("SELECT count(*) FROM projects", [], |r| r.get(0)))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn open_fails_cleanly_without_key_store() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("n.db");
        let store = MemoryKeyStore {
            broken: true,
            ..Default::default()
        };
        assert!(matches!(
            open_or_create(&p, &store),
            Err(StorageError::KeyUnavailable(_))
        ));
        assert!(!p.exists(), "no database may be created without a key");
    }

    #[test]
    fn existing_db_without_key_is_not_recreated() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("n.db");
        open_or_create(&p, &MemoryKeyStore::default()).unwrap();
        let before = std::fs::read(&p).unwrap();
        let empty = MemoryKeyStore::default();
        assert!(matches!(
            open_or_create(&p, &empty),
            Err(StorageError::KeyUnavailable(_))
        ));
        assert_eq!(std::fs::read(&p).unwrap(), before);
        assert!(
            empty.get().unwrap().is_none(),
            "no new key for an old database"
        );
    }
}
