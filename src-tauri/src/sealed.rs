//! Files Nexum keeps on disk (chat attachments, profile photo and names),
//! encrypted at rest with AES-256-GCM. The file key is random and lives in
//! the encrypted database (whose own key is in the OS secret store), so no
//! file can be read without that store. A sealed file starts with `MAGIC`;
//! a file without it is a plain file from an older version (or the user's
//! own file being attached) and is read as is. `init` seals older plain files
//! once at startup.

use std::io;
use std::path::Path;
use std::sync::OnceLock;

use crate::storage::Db;
use crate::sync::crypto::{self, SymKey};

/// First bytes of a sealed file.
const MAGIC: &[u8] = b"NXSEAL1\n";
/// Associated data: ties the ciphertext to this purpose.
const AAD: &[u8] = b"nexum/v1/file";
/// Name of the file key in the database's secrets.
const KEY_NAME: &str = "files.key";

/// The file key, loaded by `init`.
static KEY: OnceLock<SymKey> = OnceLock::new();

/// The file key. Tests use a fixed one; the app fails closed before `init`.
fn key() -> io::Result<&'static SymKey> {
    #[cfg(test)]
    {
        Ok(KEY.get_or_init(|| SymKey([9; 32])))
    }
    #[cfg(not(test))]
    {
        KEY.get()
            .ok_or_else(|| io::Error::other("the file key is not loaded"))
    }
}

/// Loads (or creates) the file key from `db`, then seals any plain files
/// left under `data_dir`'s `attachments` and `profile` folders.
pub fn init(db: &Db, data_dir: &Path) -> io::Result<()> {
    let stored =
        crate::sync::secret_get(db, KEY_NAME).map_err(|e| io::Error::other(e.to_string()))?;
    let key = match stored {
        Some(b) => SymKey::from_bytes(&b).map_err(|e| io::Error::other(e.to_string()))?,
        None => {
            let k = SymKey::generate();
            crate::sync::secret_put(db, KEY_NAME, &k.to_bytes())
                .map_err(|e| io::Error::other(e.to_string()))?;
            k
        }
    };
    let _ = KEY.set(key);
    for folder in ["attachments", "profile"] {
        seal_tree(&data_dir.join(folder))?;
    }
    Ok(())
}

/// Seals every plain file under `dir` (missing folders are fine).
fn seal_tree(dir: &Path) -> io::Result<()> {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    for entry in entries {
        let path = entry?.path();
        if path.is_dir() {
            seal_tree(&path)?;
        } else {
            let bytes = std::fs::read(&path)?;
            if !bytes.starts_with(MAGIC) {
                write(&path, &bytes)?;
            }
        }
    }
    Ok(())
}

/// Writes `bytes` to `path`, sealed. Written to a temporary file first and
/// renamed, so a crash never leaves half a file in place of the old one.
pub fn write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut out = MAGIC.to_vec();
    out.extend(crypto::seal(key()?, AAD, bytes));
    let tmp = path.with_extension("sealing");
    std::fs::write(&tmp, out)?;
    std::fs::rename(&tmp, path)
}

/// Reads `path`, opening it if sealed; a plain file comes back as is.
pub fn read(path: &Path) -> io::Result<Vec<u8>> {
    let bytes = std::fs::read(path)?;
    match bytes.strip_prefix(MAGIC) {
        Some(sealed) => crypto::open(key()?, AAD, sealed)
            .map(|b| b.to_vec())
            .map_err(|_| {
                io::Error::new(io::ErrorKind::InvalidData, "a sealed file failed to open")
            }),
        None => Ok(bytes),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn written_files_are_not_plain_and_read_back() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("photo.png");
        write(&p, b"secret picture").unwrap();
        let raw = std::fs::read(&p).unwrap();
        assert!(raw.starts_with(MAGIC));
        assert!(!raw.windows(6).any(|w| w == b"secret"));
        assert_eq!(read(&p).unwrap(), b"secret picture");
    }

    #[test]
    fn plain_files_read_as_is() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("notes.md");
        std::fs::write(&p, "# mine").unwrap();
        assert_eq!(read(&p).unwrap(), b"# mine");
    }

    #[test]
    fn a_changed_sealed_file_is_refused() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.bin");
        write(&p, b"data").unwrap();
        let mut raw = std::fs::read(&p).unwrap();
        let last = raw.len() - 1;
        raw[last] ^= 1;
        std::fs::write(&p, raw).unwrap();
        assert_eq!(read(&p).unwrap_err().kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn seal_tree_seals_old_plain_files_once() {
        let d = tempfile::tempdir().unwrap();
        let nested = d.path().join("s1").join("u1");
        std::fs::create_dir_all(&nested).unwrap();
        let p = nested.join("old.txt");
        std::fs::write(&p, "plain").unwrap();
        seal_tree(d.path()).unwrap();
        let once = std::fs::read(&p).unwrap();
        assert!(once.starts_with(MAGIC));
        seal_tree(d.path()).unwrap();
        assert_eq!(
            std::fs::read(&p).unwrap(),
            once,
            "already sealed files are left alone"
        );
        assert_eq!(read(&p).unwrap(), b"plain");
        assert!(seal_tree(&d.path().join("missing")).is_ok());
    }
}
