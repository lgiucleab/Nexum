//! Sign-in to the Nexum account through the sync Worker's Better Auth OAuth
//! provider (authorization code with PKCE, RFC 7636) in the system browser,
//! with a loopback redirect (`http://127.0.0.1:<port>/callback`, RFC 8252).
//! The app never shows a password field: the browser signs in with GitHub or
//! Google and the listener here catches the code.
//!
//! Every token request names the sync API as its `resource`, so the access
//! token is a JWT the Worker can check on its own. The access and refresh
//! tokens live in the SQLCipher database (`sync_secrets`), never in the
//! webview, and the access token is refreshed 60 s before it expires.
//! Signing out revokes the refresh token, forgets both and keeps every local
//! row.

use std::net::{Ipv4Addr, SocketAddr};
use std::ops::RangeInclusive;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use aws_lc_rs::digest;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::Url;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, oneshot};

use super::transport::{SyncConfig, TokenSource};
use super::{SyncError, secret_delete, secret_get, secret_put};
use crate::storage::Db;

/// Loopback ports tried for the redirect, in order. The app is a native
/// client, so the Worker accepts any loopback port; a fixed range keeps
/// firewalls predictable.
pub const REDIRECT_PORTS: RangeInclusive<u16> = 53682..=53691;
/// Refresh the access token this long before it expires.
const REFRESH_MARGIN_S: i64 = 60;
/// How long the loopback listener waits for the browser.
pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// How long the listener keeps answering after the first callback.
const CALLBACK_LINGER: Duration = Duration::from_secs(30);
/// Name of the token row in `sync_secrets`.
const TOKENS: &str = "session_tokens";
/// How long one sign-in server call may take.
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);

/// `n` random bytes as base64url.
fn random_b64(n: usize) -> String {
    let mut b = vec![0u8; n];
    getrandom::fill(&mut b).expect("OS randomness");
    URL_SAFE_NO_PAD.encode(b)
}

/// A PKCE `(verifier, S256 challenge)` pair; the verifier is 64 characters.
pub fn pkce() -> (String, String) {
    let verifier = random_b64(48);
    let challenge = URL_SAFE_NO_PAD.encode(digest::digest(&digest::SHA256, verifier.as_bytes()));
    (verifier, challenge)
}

/// A random `state` value that ties the callback to this sign-in.
pub fn random_state() -> String {
    random_b64(24)
}

/// The loopback redirect URI for `port`.
pub fn redirect_uri(port: u16) -> String {
    format!("http://127.0.0.1:{port}/callback")
}

/// Better Auth's OAuth endpoints under the Worker URL.
fn endpoint(cfg: &SyncConfig, name: &str) -> String {
    format!("{}/api/auth/oauth2/{name}", cfg.base())
}

/// The browser URL that starts sign-in.
pub fn sign_in_url(cfg: &SyncConfig, challenge: &str, state: &str, port: u16) -> Url {
    let mut url = Url::parse(&endpoint(cfg, "authorize")).expect("sync URL is a URL");
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &cfg.client_id)
        .append_pair("redirect_uri", &redirect_uri(port))
        // offline_access: a refresh token; email, profile: name and picture shown in settings.
        .append_pair("scope", "openid email profile offline_access")
        .append_pair("resource", &cfg.resource())
        .append_pair("state", state)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256");
    url
}

/// The query of the redirect the browser sent back.
#[derive(Debug, Default)]
pub struct Callback {
    pub code: Option<String>,
    pub state: Option<String>,
    /// OAuth `error` (e.g. `access_denied` when the user cancels).
    pub error: Option<String>,
}

impl Callback {
    /// The authorization code, if `state` matches and the server sent no error.
    pub fn code_for(self, state: &str) -> Result<String, SyncError> {
        if let Some(e) = self.error {
            return Err(SyncError::SignInFailed(e));
        }
        if self.state.as_deref() != Some(state) {
            return Err(SyncError::SignInFailed("state mismatch".into()));
        }
        self.code
            .ok_or_else(|| SyncError::SignInFailed("no code".into()))
    }
}

/// Listens on 127.0.0.1 only, on the first free port in `ports` (`0..=0` =
/// any port), for one `GET /callback`. It answers that request with
/// `page_text` (translated by the frontend) and other paths with 404, sends
/// the first callback, then keeps answering repeats for `CALLBACK_LINGER`
/// before it stops. Gives up after `SIGN_IN_TIMEOUT` (the receiver then errors).
pub async fn listen_once(
    ports: RangeInclusive<u16>,
    page_text: &str,
) -> Result<(SocketAddr, oneshot::Receiver<Callback>), SyncError> {
    let mut listener = None;
    for port in ports {
        if let Ok(l) = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
            listener = Some(l);
            break;
        }
    }
    let listener = listener.ok_or_else(|| SyncError::SignInFailed("no free port".into()))?;
    let addr = listener.local_addr()?;
    let page = format!(
        "<!doctype html><meta charset=utf-8><title>Nexum</title>\
         <body style=\"font:16px system-ui;text-align:center;padding:3em\"><p>{}</p>",
        escape_html(page_text)
    );
    let (tx, rx) = oneshot::channel();
    tokio::spawn(async move {
        let first = tokio::time::timeout(SIGN_IN_TIMEOUT, async {
            loop {
                if let Some(cb) = serve_one(&listener, &page).await {
                    return cb;
                }
            }
        })
        .await;
        let Ok(cb) = first else { return };
        let _ = tx.send(cb);
        // Browsers sometimes load the redirect twice (a prefetch, then the
        // real navigation): keep answering with the same page for a while.
        // Only the first code is used.
        let _ = tokio::time::timeout(CALLBACK_LINGER, async {
            loop {
                serve_one(&listener, &page).await;
            }
        })
        .await;
    });
    Ok((addr, rx))
}

/// Answers one request: `/callback` gets `page` and its query is returned;
/// anything else gets 404 and `None`.
async fn serve_one(listener: &TcpListener, page: &str) -> Option<Callback> {
    let (mut sock, _) = listener.accept().await.ok()?;
    let target = read_target(&mut sock).await?;
    let url = Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    if url.path() != "/callback" {
        let _ = sock
            .write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
            .await;
        return None;
    }
    let mut cb = Callback::default();
    for (k, v) in url.query_pairs() {
        match &*k {
            "code" => cb.code = Some(v.into_owned()),
            "state" => cb.state = Some(v.into_owned()),
            "error" => cb.error = Some(v.into_owned()),
            _ => {}
        }
    }
    let resp = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{page}",
        page.len()
    );
    let _ = sock.write_all(resp.as_bytes()).await;
    Some(cb)
}

/// The request target of an HTTP request line, read with a short timeout.
async fn read_target(sock: &mut tokio::net::TcpStream) -> Option<String> {
    let mut buf = vec![0u8; 8192];
    let n = tokio::time::timeout(Duration::from_secs(5), sock.read(&mut buf))
        .await
        .ok()?
        .ok()?;
    let req = String::from_utf8_lossy(&buf[..n]);
    let mut parts = req.split_whitespace();
    (parts.next()? == "GET").then_some(())?;
    parts.next().map(String::from)
}

/// Escapes text for an HTML body.
fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Seconds since the Unix epoch.
fn now_s() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// The signed-in user's tokens and email. No `Debug` or serde derive, so
/// tokens can't end up in a log or the webview.
#[derive(Clone)]
pub struct Tokens {
    pub access: String,
    pub refresh: Option<String>,
    /// Unix seconds when `access` expires.
    pub expires_at: i64,
    pub email: Option<String>,
    pub name: Option<String>,
    /// The picture URL from userinfo.
    pub picture: Option<String>,
    /// Userinfo was read with the `profile` scope (false for tokens stored by older versions).
    pub profile_known: bool,
}

/// The signed-in user's profile fields.
pub struct Identity {
    pub name: Option<String>,
    pub email: Option<String>,
    pub picture: Option<String>,
    pub profile_known: bool,
}

impl Tokens {
    /// The stored form (a JSON object in `sync_secrets`).
    fn to_bytes(&self) -> Vec<u8> {
        json!({
            "access": self.access, "refresh": self.refresh, "expires_at": self.expires_at,
            "email": self.email, "name": self.name, "picture": self.picture,
            "profile": self.profile_known,
        })
        .to_string()
        .into_bytes()
    }

    /// Reads the stored form; `None` if it is unreadable.
    fn from_bytes(b: &[u8]) -> Option<Self> {
        let v: Value = serde_json::from_slice(b).ok()?;
        Some(Self {
            access: v["access"].as_str()?.to_string(),
            refresh: v["refresh"].as_str().map(String::from),
            expires_at: v["expires_at"].as_i64()?,
            email: v["email"].as_str().map(String::from),
            name: v["name"].as_str().map(String::from),
            picture: v["picture"].as_str().map(String::from),
            // Absent in stores written before the profile scope existed.
            profile_known: v["profile"].as_bool().unwrap_or(false),
        })
    }
}

/// What the settings screen shows about the Nexum account.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub signed_in: bool,
    pub email: Option<String>,
    /// Sync may run: signed in. (Kept separate so a billing gate can join it.)
    pub enabled: bool,
}

/// The Nexum account: exchanges and refreshes tokens and keeps them in the
/// database. One per app; it is the `TokenSource` of the transport and the
/// ping socket.
pub struct AppAuth {
    cfg: SyncConfig,
    db: Arc<Db>,
    http: reqwest::Client,
    /// The tokens in memory (loaded from the database on first use). Held
    /// across the refresh call so two callers never refresh at once: the
    /// server rotates the refresh token, and a second refresh would replay
    /// the old one.
    cache: Mutex<Option<Tokens>>,
}

impl AppAuth {
    /// The account for `cfg`, storing tokens in `db`.
    pub fn new(cfg: SyncConfig, db: Arc<Db>) -> Result<Self, SyncError> {
        let http = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .user_agent(concat!("Nexum/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| SyncError::Network(e.to_string()))?;
        Ok(Self {
            cfg,
            db,
            http,
            cache: Mutex::new(None),
        })
    }

    /// The sync server this account signs in to.
    pub fn config(&self) -> &SyncConfig {
        &self.cfg
    }

    /// Trades the callback's `code` for tokens (redirect on `port`), reads the
    /// user's email, and stores them: the user is signed in.
    pub async fn exchange(&self, code: &str, verifier: &str, port: u16) -> Result<(), SyncError> {
        let redirect = redirect_uri(port);
        let tokens = self
            .token_call(
                &[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("redirect_uri", &redirect),
                    ("client_id", &self.cfg.client_id),
                    ("code_verifier", verifier),
                    ("resource", &self.cfg.resource()),
                ],
                true,
            )
            .await?
            .ok_or_else(|| SyncError::SignInFailed("code refused".into()))?;
        let mut cache = self.cache.lock().await;
        self.save(&tokens)?;
        *cache = Some(tokens);
        Ok(())
    }

    /// Signed in or not, the email, and whether sync may run.
    pub async fn status(&self) -> Result<AuthStatus, SyncError> {
        let t = self.load().await?;
        Ok(AuthStatus {
            signed_in: t.is_some(),
            email: t.as_ref().and_then(|t| t.email.clone()),
            enabled: t.is_some(),
        })
    }

    /// The signed-in user's name, email and picture URL; `None` when signed out.
    pub async fn identity(&self) -> Result<Option<Identity>, SyncError> {
        Ok(self.load().await?.map(|t| Identity {
            name: t.name,
            email: t.email,
            picture: t.picture,
            profile_known: t.profile_known,
        }))
    }

    /// Revokes the refresh token at the server (best effort: offline or a
    /// server error still signs out here) and forgets the tokens. Local data
    /// and device keys stay.
    pub async fn sign_out(&self) -> Result<(), SyncError> {
        let mut cache = self.cache.lock().await;
        self.fill(&mut cache)?;
        if let Some(refresh) = cache.as_ref().and_then(|t| t.refresh.clone()) {
            let form = [
                ("token", refresh.as_str()),
                ("token_type_hint", "refresh_token"),
                ("client_id", self.cfg.client_id.as_str()),
            ];
            let _ = self.post_form(&endpoint(&self.cfg, "revoke"), &form).await;
        }
        secret_delete(&self.db, TOKENS)?;
        *cache = None;
        Ok(())
    }

    /// POSTs `form` (urlencoded) to `url`.
    async fn post_form(
        &self,
        url: &str,
        form: &[(&str, &str)],
    ) -> Result<reqwest::Response, SyncError> {
        // Form body built by hand: reqwest's `form` feature isn't enabled.
        let mut body = Url::parse("http://x/").expect("static URL");
        body.query_pairs_mut().extend_pairs(form);
        self.http
            .post(url)
            .header(
                reqwest::header::CONTENT_TYPE,
                "application/x-www-form-urlencoded",
            )
            .body(body.query().unwrap_or("").to_string())
            .send()
            .await
            .map_err(|e| SyncError::Network(e.to_string()))
    }

    /// The cached tokens, loading them from the database on first use.
    async fn load(&self) -> Result<Option<Tokens>, SyncError> {
        let mut cache = self.cache.lock().await;
        self.fill(&mut cache)?;
        Ok(cache.clone())
    }

    /// Loads the stored tokens into an empty cache.
    fn fill(&self, cache: &mut Option<Tokens>) -> Result<(), SyncError> {
        if cache.is_none() {
            *cache = secret_get(&self.db, TOKENS)?.and_then(|b| Tokens::from_bytes(&b));
        }
        Ok(())
    }

    /// Writes `t` to `sync_secrets`.
    fn save(&self, t: &Tokens) -> Result<(), SyncError> {
        secret_put(&self.db, TOKENS, &t.to_bytes())
    }

    /// POSTs a token grant and, on success and when `with_email`, reads
    /// userinfo for the new access token. `Ok(None)` = the server refused the
    /// grant (HTTP 400/401).
    async fn token_call(
        &self,
        form: &[(&str, &str)],
        with_email: bool,
    ) -> Result<Option<Tokens>, SyncError> {
        let net = |e: reqwest::Error| SyncError::Network(e.to_string());
        let resp = self.post_form(&endpoint(&self.cfg, "token"), form).await?;
        let status = resp.status();
        if matches!(status.as_u16(), 400 | 401) {
            return Ok(None);
        }
        let text = resp.text().await.map_err(net)?;
        if !status.is_success() {
            return Err(SyncError::Server(format!("token: {status}")));
        }
        let v: Value = serde_json::from_str(&text)
            .map_err(|e| SyncError::Server(format!("token: bad reply: {e}")))?;
        let access = v["access_token"]
            .as_str()
            .ok_or_else(|| SyncError::Server("token: no access_token".into()))?
            .to_string();
        if !with_email {
            return Ok(Some(Tokens {
                access,
                refresh: v["refresh_token"].as_str().map(String::from),
                expires_at: now_s() + v["expires_in"].as_i64().unwrap_or(0),
                email: None,
                name: None,
                picture: None,
                profile_known: false,
            }));
        }
        let info: Value = self
            .http
            .get(endpoint(&self.cfg, "userinfo"))
            .bearer_auth(&access)
            .send()
            .await
            .map_err(net)?
            .error_for_status()
            .map_err(|e| SyncError::Server(format!("userinfo: {e}")))?
            .text()
            .await
            .map_err(net)
            .and_then(|t| {
                serde_json::from_str(&t).map_err(|e| SyncError::Server(format!("userinfo: {e}")))
            })?;
        Ok(Some(Tokens {
            access,
            refresh: v["refresh_token"].as_str().map(String::from),
            expires_at: now_s() + v["expires_in"].as_i64().unwrap_or(0),
            email: info["email"].as_str().map(String::from),
            name: info["name"].as_str().map(String::from),
            picture: info["picture"].as_str().map(String::from),
            profile_known: true,
        }))
    }
}

#[async_trait]
impl TokenSource for AppAuth {
    /// The access token, refreshed first when it expires within 60 s. A
    /// refused refresh signs the user out (`Unauthorized`).
    async fn token(&self) -> Result<String, SyncError> {
        let mut cache = self.cache.lock().await;
        self.fill(&mut cache)?;
        let t = cache.as_ref().ok_or(SyncError::Unauthorized)?;
        if t.expires_at - REFRESH_MARGIN_S > now_s() {
            return Ok(t.access.clone());
        }
        let Some(refresh) = t.refresh.clone() else {
            return Err(SyncError::Unauthorized);
        };
        let client_id = self.cfg.client_id.clone();
        let resource = self.cfg.resource();
        let (email, name, picture, profile_known) = (
            t.email.clone(),
            t.name.clone(),
            t.picture.clone(),
            t.profile_known,
        );
        // No userinfo here: the server has already rotated the refresh token,
        // so nothing may stand between its answer and saving the new tokens.
        let fresh = self
            .token_call(
                &[
                    ("grant_type", "refresh_token"),
                    ("refresh_token", &refresh),
                    ("client_id", &client_id),
                    ("resource", &resource),
                ],
                false,
            )
            .await?;
        let Some(mut fresh) = fresh else {
            secret_delete(&self.db, TOKENS)?;
            *cache = None;
            return Err(SyncError::Unauthorized);
        };
        // Keep the old refresh token if the server didn't rotate it.
        fresh.refresh = fresh.refresh.or(Some(refresh));
        fresh.email = email;
        fresh.name = name;
        fresh.picture = picture;
        fresh.profile_known = profile_known;
        self.save(&fresh)?;
        let access = fresh.access.clone();
        *cache = Some(fresh);
        Ok(access)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_tokens_without_name_load() {
        let t =
            Tokens::from_bytes(br#"{"access":"a","refresh":null,"expires_at":5,"email":"e@x"}"#)
                .unwrap();
        assert!(t.name.is_none() && t.picture.is_none() && !t.profile_known);
        // A re-save (the hourly refresh) must not make an old store look current.
        let again = Tokens::from_bytes(&t.to_bytes()).unwrap();
        assert!(!again.profile_known);
        let mut fresh = again;
        fresh.profile_known = true;
        assert!(Tokens::from_bytes(&fresh.to_bytes()).unwrap().profile_known);
    }
}
