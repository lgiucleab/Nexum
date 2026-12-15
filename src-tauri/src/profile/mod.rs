//! The user's profile picture and own names. Under `<data_dir>/profile/`:
//! `names.json` (the full name and alias the user typed) and two pictures:
//! `sync.img` (the picture the sign-in provider gave, downloaded once after
//! sign-in) and `own.img` (a PNG the user picked; it wins), all encrypted at
//! rest (`crate::sealed`). Photos reach the
//! page as data URLs, so the page CSP never has to allow a remote image.

pub mod commands;

use std::path::{Path, PathBuf};

use base64::{Engine, engine::general_purpose::STANDARD};

/// Largest picture accepted, downloaded or uploaded.
pub const MAX_BYTES: usize = 1024 * 1024;
/// The first bytes of every PNG file.
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

/// Why a picture was refused or could not be stored.
#[derive(Debug, thiserror::Error)]
pub enum ProfileError {
    #[error("the picture URL is not https")]
    NotHttps,
    #[error("the picture is not an image")]
    NotImage,
    #[error("the picture is over 1 MiB")]
    TooBig,
    #[error("picture download failed")]
    Network,
    #[error("not a PNG of at most 1 MiB")]
    InvalidPhoto,
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

impl ProfileError {
    /// The code the frontend translates (only uploads reach the user).
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidPhoto => "profile.invalid_photo",
            _ => "storage.io",
        }
    }
}

/// Downloads the sign-in picture at `url`: https only (also across
/// redirects), an `image/*` content type, at most 1 MiB (counted while
/// streaming, so an endless body is cut).
pub async fn fetch_picture(url: &str) -> Result<Vec<u8>, ProfileError> {
    fetch(&picture_client(true), url, true).await
}

/// A client for the picture download. Its redirect policy follows at most 3
/// hops and refuses any hop that is not https, so a redirect can't downgrade
/// the download; `https_only` also makes the client itself refuse http (off
/// only in tests, whose loopback server is http).
fn picture_client(https_only: bool) -> reqwest::Client {
    reqwest::Client::builder()
        .https_only(https_only)
        .redirect(reqwest::redirect::Policy::custom(|a| {
            if a.url().scheme() != "https" {
                a.error("redirect to a non-https URL")
            } else if a.previous().len() >= 3 {
                a.error("too many redirects")
            } else {
                a.follow()
            }
        }))
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .expect("static client settings")
}

/// `fetch_picture` with the client and the https check of the start and final URL injected.
async fn fetch(
    client: &reqwest::Client,
    url: &str,
    https_only: bool,
) -> Result<Vec<u8>, ProfileError> {
    if https_only && !url.starts_with("https://") {
        return Err(ProfileError::NotHttps);
    }
    let mut resp = client
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| ProfileError::Network)?;
    if https_only && resp.url().scheme() != "https" {
        return Err(ProfileError::NotHttps);
    }
    let is_image = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().to_ascii_lowercase().starts_with("image/"));
    if !is_image {
        return Err(ProfileError::NotImage);
    }
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|_| ProfileError::Network)? {
        if body.len() + chunk.len() > MAX_BYTES {
            return Err(ProfileError::TooBig);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// The folder holding the picture files.
pub fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("profile")
}

/// Stores the sign-in picture as `sync.img`.
pub fn store_synced(data_dir: &Path, bytes: &[u8]) -> Result<(), ProfileError> {
    write(&dir(data_dir), "sync.img", bytes)
}

/// Stores the user's own picture as `own.img`; only a PNG of at most 1 MiB.
pub fn set_photo(data_dir: &Path, png: &[u8]) -> Result<(), ProfileError> {
    if !png.starts_with(PNG_SIGNATURE) || png.len() > MAX_BYTES {
        return Err(ProfileError::InvalidPhoto);
    }
    write(&dir(data_dir), "own.img", png)
}

/// Deletes the user's own picture (the sign-in one shows again).
pub fn clear_photo(data_dir: &Path) -> Result<(), ProfileError> {
    match std::fs::remove_file(dir(data_dir).join("own.img")) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// Deletes the sign-in picture (on sign-out); the user's own one stays.
pub fn clear_synced(data_dir: &Path) {
    let _ = std::fs::remove_file(dir(data_dir).join("sync.img"));
}

/// Writes `name` in `dir`, creating the folder.
fn write(dir: &Path, name: &str, bytes: &[u8]) -> Result<(), ProfileError> {
    std::fs::create_dir_all(dir)?;
    Ok(crate::sealed::write(&dir.join(name), bytes)?)
}

/// The full name and alias the user typed; each wins over the sign-in name.
#[derive(Debug, Default, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Names {
    pub full_name: Option<String>,
    pub alias: Option<String>,
}

/// Longest name kept, in characters.
const MAX_NAME: usize = 80;

/// The stored names; none when never set or unreadable.
pub fn names(data_dir: &Path) -> Names {
    crate::sealed::read(&dir(data_dir).join("names.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Stores `names`, trimmed and cut to 80 characters; a blank one is cleared.
pub fn set_names(data_dir: &Path, names: &Names) -> Result<Names, ProfileError> {
    let clean = |n: &Option<String>| {
        let n: String = n
            .as_deref()
            .unwrap_or("")
            .trim()
            .chars()
            .take(MAX_NAME)
            .collect();
        (!n.is_empty()).then_some(n)
    };
    let kept = Names {
        full_name: clean(&names.full_name),
        alias: clean(&names.alias),
    };
    let json = serde_json::to_vec(&kept).map_err(std::io::Error::other)?;
    write(&dir(data_dir), "names.json", &json)?;
    Ok(kept)
}

/// The picture to show as a data URL, and whether it is the user's own.
/// `own.img` wins over `sync.img`; a stored file of an unknown type is skipped.
pub fn current_photo(data_dir: &Path) -> Option<(String, bool)> {
    [("own.img", true), ("sync.img", false)]
        .into_iter()
        .find_map(|(name, own)| {
            let bytes = crate::sealed::read(&dir(data_dir).join(name)).ok()?;
            let mime = sniff_mime(&bytes)?;
            Some((
                format!("data:{mime};base64,{}", STANDARD.encode(bytes)),
                own,
            ))
        })
}

/// The image type from the file's first bytes (the only raster types an
/// `<img>` shows safely; SVG is never accepted).
fn sniff_mime(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(PNG_SIGNATURE) {
        Some("image/png")
    } else if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if b.starts_with(b"GIF8") {
        Some("image/gif")
    } else if b.len() > 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// A loopback server answering every request with `content_type` and a
    /// body of `len` bytes, streamed without a content-length.
    async fn serve(content_type: &'static str, len: usize) -> String {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/p", l.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut s, _)) = l.accept().await {
                let mut buf = [0u8; 2048];
                let _ = s.read(&mut buf).await;
                let head = format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: {content_type}\r\nconnection: close\r\n\r\n"
                );
                let _ = s.write_all(head.as_bytes()).await;
                let _ = s.write_all(&vec![7u8; len]).await;
            }
        });
        url
    }

    #[tokio::test]
    async fn fetch_picture_rejects_http() {
        let url = serve("image/png", 10).await;
        let r = fetch_picture(&url).await;
        assert!(matches!(r, Err(ProfileError::NotHttps)));
    }

    #[tokio::test]
    async fn fetch_picture_refuses_a_redirect_to_http() {
        let target = serve("image/png", 10).await;
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/p", l.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut s, _)) = l.accept().await {
                let mut buf = [0u8; 2048];
                let _ = s.read(&mut buf).await;
                let r = format!(
                    "HTTP/1.1 302 Found\r\nlocation: {target}\r\ncontent-length: 0\r\n\r\n"
                );
                let _ = s.write_all(r.as_bytes()).await;
            }
        });
        let r = fetch(&picture_client(false), &url, false).await;
        assert!(matches!(r, Err(ProfileError::Network)));
    }

    #[tokio::test]
    async fn fetch_picture_rejects_non_image() {
        let url = serve("text/html", 10).await;
        let r = fetch(&picture_client(false), &url, false).await;
        assert!(matches!(r, Err(ProfileError::NotImage)));
    }

    #[tokio::test]
    async fn fetch_picture_rejects_large() {
        let url = serve("image/png", MAX_BYTES + 1).await;
        let r = fetch(&picture_client(false), &url, false).await;
        assert!(matches!(r, Err(ProfileError::TooBig)));
        let ok = serve("image/png", MAX_BYTES).await;
        assert_eq!(
            fetch(&picture_client(false), &ok, false)
                .await
                .unwrap()
                .len(),
            MAX_BYTES
        );
    }

    #[test]
    fn photo_upload_rejects_non_image() {
        let t = tempfile::tempdir().unwrap();
        let r = set_photo(t.path(), b"GIF89a....");
        assert!(matches!(r, Err(ProfileError::InvalidPhoto)));
        let mut big = PNG_SIGNATURE.to_vec();
        big.resize(MAX_BYTES + 1, 0);
        assert!(matches!(
            set_photo(t.path(), &big),
            Err(ProfileError::InvalidPhoto)
        ));
    }

    #[test]
    fn names_are_trimmed_cut_and_cleared() {
        let t = tempfile::tempdir().unwrap();
        assert_eq!(names(t.path()), Names::default());
        let long = "x".repeat(100);
        let kept = set_names(
            t.path(),
            &Names {
                full_name: Some("  Ada Lovelace ".into()),
                alias: Some(long),
            },
        )
        .unwrap();
        assert_eq!(kept.full_name.as_deref(), Some("Ada Lovelace"));
        assert_eq!(kept.alias.as_ref().map(|a| a.len()), Some(80));
        assert_eq!(names(t.path()), kept);
        set_names(
            t.path(),
            &Names {
                full_name: Some("  ".into()),
                alias: None,
            },
        )
        .unwrap();
        assert_eq!(names(t.path()), Names::default());
    }

    #[test]
    fn own_photo_wins() {
        let t = tempfile::tempdir().unwrap();
        let mut jpeg = vec![0xFF, 0xD8, 0xFF];
        jpeg.push(0);
        store_synced(t.path(), &jpeg).unwrap();
        let (url, own) = current_photo(t.path()).unwrap();
        assert!(url.starts_with("data:image/jpeg;base64,") && !own);
        set_photo(t.path(), PNG_SIGNATURE).unwrap();
        let (url, own) = current_photo(t.path()).unwrap();
        assert!(url.starts_with("data:image/png;base64,") && own);
        clear_photo(t.path()).unwrap();
        assert!(!current_photo(t.path()).unwrap().1);
    }
}
