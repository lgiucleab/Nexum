//! Chat attachments: images, Markdown and PDF the user attaches to a message.
//! On send they are checked (type, size, count) and copied into Nexum's data
//! folder, so the chat keeps showing them and pasted images get a file. Only
//! files inside that folder can be read back for display.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Most attachments in one message.
pub const MAX_COUNT: usize = 10;
/// Size limits in bytes, from Claude's own limits.
pub const MAX_IMAGE: u64 = 5 * 1024 * 1024;
pub const MAX_PDF: u64 = 32 * 1024 * 1024;
pub const MAX_MD: u64 = 1024 * 1024;

/// Where an attachment comes from: a file the user picked or dropped, or
/// bytes they pasted (a screenshot has no file).
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum AttachmentSource {
    Path { path: PathBuf },
    Bytes { name: String, bytes: Vec<u8> },
}

/// A saved attachment, as stored on the user message. `path` is the copy in
/// Nexum's data folder; it is left out of sync, so other devices get none.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AttachmentRef {
    pub name: String,
    pub mime: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<PathBuf>,
}

/// Why an attachment can't be used.
#[derive(Debug, thiserror::Error)]
pub enum AttachmentError {
    #[error("only images, .md and PDF can be attached: {0}")]
    Type(String),
    #[error("{0} is too big")]
    TooBig(String),
    #[error("at most {MAX_COUNT} files per message")]
    TooMany,
    #[error("not an attachment of Nexum")]
    Outside,
    #[error("{0} was moved or deleted")]
    Missing(String),
    #[error(transparent)]
    Io(#[from] io::Error),
}

impl AttachmentError {
    /// The code the frontend translates.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Type(_) => "attachment.type",
            Self::TooBig(_) => "attachment.too_big",
            Self::TooMany => "attachment.too_many",
            Self::Outside => "attachment.outside",
            Self::Missing(_) => "attachment.missing",
            Self::Io(_) => "attachment.failed",
        }
    }
}

/// Paths the file picker returned. Only these can be sent from disk, so the
/// webview can't name a file the user didn't pick. They stay allowed, so a
/// failed send can be retried.
#[derive(Default)]
pub struct Picked(std::sync::Mutex<std::collections::HashSet<PathBuf>>);

impl Picked {
    /// Records paths the user picked.
    pub fn grant(&self, paths: Vec<PathBuf>) {
        self.0.lock().unwrap().extend(paths);
    }

    /// Checks that every path source was picked.
    pub fn check(&self, sources: &[AttachmentSource]) -> Result<(), AttachmentError> {
        let set = self.0.lock().unwrap();
        let paths: Vec<&PathBuf> = sources
            .iter()
            .filter_map(|s| match s {
                AttachmentSource::Path { path } => Some(path),
                AttachmentSource::Bytes { .. } => None,
            })
            .collect();
        if paths.iter().all(|p| set.contains(*p)) {
            Ok(())
        } else {
            Err(AttachmentError::Outside)
        }
    }
}

/// The MIME type for a supported file name, by extension.
pub fn mime_of(name: &str) -> Option<&'static str> {
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "md" => "text/markdown",
        "pdf" => "application/pdf",
        _ => return None,
    })
}

/// The size limit for a MIME type.
fn limit(mime: &str) -> u64 {
    match mime {
        "application/pdf" => MAX_PDF,
        "text/markdown" => MAX_MD,
        _ => MAX_IMAGE,
    }
}

/// Whether the contents match the type the name claims, so a renamed file
/// isn't sent to a CLI as something it isn't.
fn contents_match(mime: &str, b: &[u8]) -> bool {
    match mime {
        "image/png" => b.starts_with(b"\x89PNG"),
        "image/jpeg" => b.starts_with(&[0xFF, 0xD8, 0xFF]),
        "image/gif" => b.starts_with(b"GIF8"),
        "image/webp" => b.len() >= 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP",
        "application/pdf" => b.starts_with(b"%PDF"),
        "text/markdown" => std::str::from_utf8(b).is_ok(),
        _ => false,
    }
}

/// Checks a file's name, size and contents; returns its bare file name (a
/// pasted name can't point elsewhere) and its type.
fn check(name: &str, bytes: &[u8]) -> Result<(String, &'static str), AttachmentError> {
    let name = Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_string();
    let mime = mime_of(&name).ok_or_else(|| AttachmentError::Type(name.clone()))?;
    if bytes.len() as u64 > limit(mime) {
        return Err(AttachmentError::TooBig(name));
    }
    if !contents_match(mime, bytes) {
        return Err(AttachmentError::Type(name));
    }
    Ok((name, mime))
}

/// Decodes `%XX` escapes (the frontend's `encodeURIComponent`); a broken
/// escape is kept as it is.
pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = b
            .get(i + 1..i + 3)
            .and_then(|h| std::str::from_utf8(h).ok());
        match (b[i], hex.and_then(|h| u8::from_str_radix(h, 16).ok())) {
            (b'%', Some(v)) => {
                out.push(v);
                i += 3;
            }
            (c, _) => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Writes pasted or dropped bytes into `dir` (the staging folder) after the
/// same checks as [`save`], so they can then be sent like a picked file.
pub fn stage(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, AttachmentError> {
    let (name, _) = check(name, bytes)?;
    let folder = dir.join(uuid::Uuid::now_v7().to_string());
    fs::create_dir_all(&folder)?;
    let path = folder.join(name);
    crate::sealed::write(&path, bytes)?;
    Ok(path)
}

/// Checks every source, then copies them into `dir` (created if needed).
/// `blocked` says which paths may never be read (CLI settings and sign-in
/// folders). Nothing is written unless every source passes; a failed write
/// removes what was already written.
pub fn save(
    dir: &Path,
    sources: &[AttachmentSource],
    blocked: &dyn Fn(&Path) -> bool,
) -> Result<Vec<AttachmentRef>, AttachmentError> {
    if sources.len() > MAX_COUNT {
        return Err(AttachmentError::TooMany);
    }
    let mut checked = Vec::with_capacity(sources.len());
    for source in sources {
        let (name, bytes) = match source {
            AttachmentSource::Path { path } => {
                let name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or_default()
                    .to_string();
                let mime = mime_of(&name).ok_or_else(|| AttachmentError::Type(name.clone()))?;
                // Checked first: a missing file would otherwise look "blocked".
                if !path.exists() {
                    return Err(AttachmentError::Missing(name));
                }
                if blocked(path) {
                    return Err(AttachmentError::Outside);
                }
                // Size first, so a huge file is never read into memory.
                if fs::metadata(path)?.len() > limit(mime) {
                    return Err(AttachmentError::TooBig(name));
                }
                // A staged paste is sealed; a file the user picked is plain.
                (name, crate::sealed::read(path)?)
            }
            AttachmentSource::Bytes { name, bytes } => (name.clone(), bytes.clone()),
        };
        let (name, mime) = check(&name, &bytes)?;
        checked.push((name, mime, bytes));
    }
    fs::create_dir_all(dir)?;
    let mut saved = Vec::with_capacity(checked.len());
    for (name, mime, bytes) in checked {
        // Each copy in its own folder, so it keeps the user's exact file name.
        let path = dir.join(uuid::Uuid::now_v7().to_string()).join(&name);
        let written = fs::create_dir(path.parent().expect("has a folder"))
            .and_then(|()| crate::sealed::write(&path, &bytes));
        if let Err(e) = written {
            remove(&saved);
            return Err(e.into());
        }
        saved.push(AttachmentRef {
            name,
            mime: mime.to_string(),
            path: Some(path),
        });
    }
    Ok(saved)
}

/// Removes saved copies (a send that failed after saving).
pub fn remove(saved: &[AttachmentRef]) {
    for p in saved.iter().filter_map(|a| a.path.as_ref()) {
        let _ = fs::remove_file(p);
        if let Some(folder) = p.parent() {
            let _ = fs::remove_dir(folder);
        }
    }
}

/// Reads a saved attachment for display: only inside `<data_dir>/attachments`,
/// checked on the canonical path so `..` and links can't leave it.
pub fn read(data_dir: &Path, path: &Path) -> Result<Vec<u8>, AttachmentError> {
    let root = data_dir.join("attachments").canonicalize()?;
    let full = path.canonicalize().map_err(|_| AttachmentError::Outside)?;
    if !full.starts_with(&root) {
        return Err(AttachmentError::Outside);
    }
    Ok(crate::sealed::read(&full)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest";
    const PDF: &[u8] = b"%PDF-1.4 rest";

    /// A source of pasted bytes.
    fn bytes(name: &str, b: &[u8]) -> AttachmentSource {
        AttachmentSource::Bytes {
            name: name.into(),
            bytes: b.to_vec(),
        }
    }
    const OPEN: &dyn Fn(&Path) -> bool = &|_| false;

    #[test]
    fn saves_paths_and_bytes_with_their_mime() {
        let t = tempfile::tempdir().unwrap();
        let src = t.path().join("notes.md");
        fs::write(&src, "# hi").unwrap();
        let dir = t.path().join("att");
        let saved = save(
            &dir,
            &[
                AttachmentSource::Path { path: src },
                bytes("shot.png", PNG),
                bytes("a.pdf", PDF),
            ],
            OPEN,
        )
        .unwrap();
        let mimes: Vec<_> = saved.iter().map(|a| a.mime.as_str()).collect();
        assert_eq!(mimes, ["text/markdown", "image/png", "application/pdf"]);
        for a in &saved {
            assert!(a.path.as_ref().unwrap().starts_with(&dir));
        }
        let png = saved[1].path.as_ref().unwrap();
        // Encrypted on disk, the original through `sealed::read`.
        assert_ne!(fs::read(png).unwrap(), PNG);
        assert_eq!(crate::sealed::read(png).unwrap(), PNG);
    }

    #[test]
    fn refuses_wrong_type_too_big_and_too_many() {
        let t = tempfile::tempdir().unwrap();
        let code = |s: &[AttachmentSource]| save(t.path(), s, OPEN).unwrap_err().code();
        assert_eq!(code(&[bytes("a.docx", b"PK")]), "attachment.type");
        // A PNG name with other contents is refused too.
        assert_eq!(code(&[bytes("a.png", b"not an image")]), "attachment.type");
        let big = [PNG, &vec![0; MAX_IMAGE as usize][..]].concat();
        assert_eq!(code(&[bytes("big.png", &big)]), "attachment.too_big");
        let many: Vec<_> = (0..=MAX_COUNT)
            .map(|i| bytes(&format!("{i}.png"), PNG))
            .collect();
        assert_eq!(code(&many), "attachment.too_many");
    }

    #[test]
    fn staged_bytes_become_a_checked_file() {
        let t = tempfile::tempdir().unwrap();
        let path = stage(t.path(), "../shot.png", PNG).unwrap();
        // Only the file name is kept, inside the staging folder.
        assert!(path.starts_with(t.path()));
        assert_eq!(path.file_name().unwrap(), "shot.png");
        assert_ne!(fs::read(&path).unwrap(), PNG);
        assert_eq!(crate::sealed::read(&path).unwrap(), PNG);
        let code = |name: &str, b: &[u8]| stage(t.path(), name, b).unwrap_err().code();
        assert_eq!(code("a.docx", b"PK"), "attachment.type");
        assert_eq!(code("a.png", b"not png"), "attachment.type");
        let big = [PNG, &vec![0; MAX_IMAGE as usize][..]].concat();
        assert_eq!(code("big.png", &big), "attachment.too_big");
    }

    #[test]
    fn percent_decode_reads_encoded_names() {
        assert_eq!(percent_decode("my%20notes%20%231.md"), "my notes #1.md");
        assert_eq!(percent_decode("caf%C3%A9.png"), "café.png");
        assert_eq!(percent_decode("100%.png"), "100%.png");
    }

    #[test]
    fn a_moved_file_says_so() {
        let t = tempfile::tempdir().unwrap();
        let gone = AttachmentSource::Path {
            path: t.path().join("gone.png"),
        };
        // Not "a CLI's settings folder": the file just isn't there any more.
        let err = save(t.path(), &[gone], &|_| true).unwrap_err();
        assert_eq!(err.code(), "attachment.missing");
    }

    #[test]
    fn blocked_paths_are_refused() {
        let t = tempfile::tempdir().unwrap();
        let src = t.path().join("CLAUDE.md");
        fs::write(&src, "x").unwrap();
        let err = save(t.path(), &[AttachmentSource::Path { path: src }], &|_| true);
        assert_eq!(err.unwrap_err().code(), "attachment.outside");
    }

    #[test]
    fn same_name_twice_keeps_both_with_their_own_name() {
        let t = tempfile::tempdir().unwrap();
        let saved = save(
            t.path(),
            &[bytes("shot.png", PNG), bytes("shot.png", PNG)],
            OPEN,
        )
        .unwrap();
        assert_ne!(saved[0].path, saved[1].path);
        // The CLI sees the user's file name, not a renamed copy.
        for a in &saved {
            assert_eq!(a.path.as_ref().unwrap().file_name().unwrap(), "shot.png");
        }
    }

    #[test]
    fn failed_send_leaves_no_copies() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("att");
        let big = [PDF, &vec![0; MAX_PDF as usize][..]].concat();
        assert!(save(&dir, &[bytes("ok.png", PNG), bytes("big.pdf", &big)], OPEN).is_err());
        assert!(!dir.exists() || fs::read_dir(&dir).unwrap().next().is_none());
        // And copies of a send that failed later can be removed.
        let saved = save(&dir, &[bytes("ok.png", PNG)], OPEN).unwrap();
        remove(&saved);
        assert!(!saved[0].path.as_ref().unwrap().exists());
    }

    #[test]
    fn only_picked_paths_can_be_sent() {
        let picked = Picked::default();
        let path = |p: &str| AttachmentSource::Path { path: p.into() };
        picked.grant(vec!["/u/a.png".into()]);
        let err = picked
            .check(&[path("/u/a.png"), path("/u/s.pdf")])
            .unwrap_err();
        assert_eq!(err.code(), "attachment.outside");
        picked
            .check(&[path("/u/a.png"), bytes("p.png", PNG)])
            .unwrap();
        // Still allowed: a failed send can be retried.
        picked.check(&[path("/u/a.png")]).unwrap();
    }

    #[test]
    fn read_refuses_paths_outside_the_folder() {
        let t = tempfile::tempdir().unwrap();
        let att = t.path().join("attachments/s1");
        fs::create_dir_all(&att).unwrap();
        fs::write(att.join("a.png"), PNG).unwrap();
        fs::write(t.path().join("secret.txt"), "x").unwrap();
        assert_eq!(read(t.path(), &att.join("a.png")).unwrap(), PNG);
        let up = att.join("../../secret.txt");
        assert_eq!(
            read(t.path(), &up).unwrap_err().code(),
            "attachment.outside"
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(t.path().join("secret.txt"), att.join("link.png")).unwrap();
            let err = read(t.path(), &att.join("link.png")).unwrap_err();
            assert_eq!(err.code(), "attachment.outside");
        }
    }
}
