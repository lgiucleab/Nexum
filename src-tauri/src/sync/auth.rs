//! Sign-in to the Nexum account with Clerk (OAuth 2.0 authorization code
//! with PKCE, RFC 7636) through the system browser and a loopback redirect
//! (`http://127.0.0.1:<port>/callback`, RFC 8252). There is no Clerk SDK for
//! Tauri, so the app never shows a password field: the browser signs in and
//! the listener here catches the code.
//!
//! The tokens are Clerk's OAuth access and refresh tokens. They live in the
//! SQLCipher database (`sync_secrets`), never in the webview, and the access
//! token is refreshed 60 s before it expires. Signing out forgets them and
//! keeps every local row.
//!
//! The Clerk OAuth app must list each `http://127.0.0.1:<port>/callback` for
//! the ports in `REDIRECT_PORTS` as a redirect URI.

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

/// Loopback ports tried for the redirect, in order (registered in Clerk).
pub const REDIRECT_PORTS: RangeInclusive<u16> = 53682..=53691;
/// Refresh the access token this long before it expires.
const REFRESH_MARGIN_S: i64 = 60;
/// How long the loopback listener waits for the browser.
pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// Name of the token row in `sync_secrets`.
const TOKENS: &str = "clerk_tokens";
/// How long one Clerk call may take.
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

/// Clerk's base URL: `https://<host>`, or the value as is when it already
/// has a scheme (the tests' local fake Clerk).
fn clerk_base(cfg: &SyncConfig) -> String {
    let v = cfg.clerk_frontend_api.trim_end_matches('/');
    if v.contains("://") {
        v.to_string()
    } else {
        format!("https://{v}")
    }
}

/// The loopback redirect URI for `port`.
pub fn redirect_uri(port: u16) -> String {
    format!("http://127.0.0.1:{port}/callback")
}

/// The browser URL that starts sign-in.
pub fn sign_in_url(cfg: &SyncConfig, challenge: &str, state: &str, port: u16) -> Url {
    let mut url =
        Url::parse(&format!("{}/oauth/authorize", clerk_base(cfg))).expect("Clerk base is a URL");
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &cfg.clerk_client_id)
        .append_pair("redirect_uri", &redirect_uri(port))
        // `public_metadata` carries the `sync` flag (read from userinfo).
        .append_pair("scope", "openid profile email public_metadata")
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
    /// The authorization code, if `state` matches and Clerk sent no error.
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
/// `page_text` (translated by the frontend) and other paths with 404, then
/// stops. Gives up after `SIGN_IN_TIMEOUT` (the receiver then errors).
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
        let _ = tokio::time::timeout(SIGN_IN_TIMEOUT, async {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    continue;
                };
                let Some(target) = read_target(&mut sock).await else {
                    continue;
                };
                let Ok(url) = Url::parse(&format!("http://127.0.0.1{target}")) else {
                    continue;
                };
                if url.path() != "/callback" {
                    let _ = sock
                        .write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
                        .await;
                    continue;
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
                let _ = tx.send(cb);
                return;
            }
        })
        .await;
    });
    Ok((addr, rx))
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

/// The signed-in user's tokens and what Clerk says about them. No `Debug`
/// or serde derive, so tokens can't end up in a log or the webview.
#[derive(Clone)]
pub struct Tokens {
    pub access: String,
    pub refresh: Option<String>,
    /// Unix seconds when `access` expires.
    pub expires_at: i64,
    pub email: Option<String>,
    /// The `sync` flag in the user's Clerk public metadata (absent = `None`).
    pub sync_flag: Option<bool>,
}

/// Whether sync is allowed for this user: the `sync` flag, absent = allowed.
pub fn allowed(t: &Tokens) -> bool {
    t.sync_flag != Some(false)
}

impl Tokens {
    /// The stored form (a JSON object in `sync_secrets`).
    fn to_bytes(&self) -> Vec<u8> {
        json!({
            "access": self.access, "refresh": self.refresh, "expires_at": self.expires_at,
            "email": self.email, "sync_flag": self.sync_flag,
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
            sync_flag: v["sync_flag"].as_bool(),
        })
    }
}

/// What the settings screen shows about the Nexum account.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub signed_in: bool,
    pub email: Option<String>,
    /// Signed in and the `sync` flag allows it.
    pub enabled: bool,
}

/// The Nexum account: exchanges and refreshes Clerk tokens and keeps them in
/// the database. One per app; it is the `TokenSource` of the transport.
pub struct ClerkAuth {
    cfg: SyncConfig,
    db: Arc<Db>,
    http: reqwest::Client,
    /// The tokens in memory (loaded from the database on first use). Held
    /// across the refresh call so two callers never refresh at once: Clerk
    /// may rotate the refresh token, and a second refresh would use a dead one.
    cache: Mutex<Option<Tokens>>,
}

impl ClerkAuth {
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

    /// The Clerk and Supabase identifiers this account uses.
    pub fn config(&self) -> &SyncConfig {
        &self.cfg
    }

    /// Trades the callback's `code` for tokens (redirect on `port`), reads the
    /// user's email and `sync` flag, and stores them: the user is signed in.
    pub async fn exchange(&self, code: &str, verifier: &str, port: u16) -> Result<(), SyncError> {
        let redirect = redirect_uri(port);
        let tokens = self
            .token_call(&[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", &redirect),
                ("client_id", &self.cfg.clerk_client_id),
                ("code_verifier", verifier),
            ])
            .await?
            .ok_or_else(|| SyncError::SignInFailed("code refused".into()))?;
        let mut cache = self.cache.lock().await;
        self.save(&tokens)?;
        *cache = Some(tokens);
        Ok(())
    }

    /// Signed in or not, the email, and whether sync is allowed.
    pub async fn status(&self) -> Result<AuthStatus, SyncError> {
        let t = self.load().await?;
        Ok(AuthStatus {
            signed_in: t.is_some(),
            email: t.as_ref().and_then(|t| t.email.clone()),
            enabled: t.as_ref().is_some_and(allowed),
        })
    }

    /// Forgets the tokens. Local data and device keys stay.
    // shortcut: the refresh token is only deleted here, not revoked at Clerk;
    // add a revoke call if Clerk's endpoint for it is confirmed live.
    pub async fn sign_out(&self) -> Result<(), SyncError> {
        let mut cache = self.cache.lock().await;
        secret_delete(&self.db, TOKENS)?;
        *cache = None;
        Ok(())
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

    /// POSTs a form to `/oauth/token` and, on success, reads userinfo for the
    /// new access token. `Ok(None)` = Clerk refused the grant (HTTP 400/401).
    async fn token_call(&self, form: &[(&str, &str)]) -> Result<Option<Tokens>, SyncError> {
        let net = |e: reqwest::Error| SyncError::Network(e.to_string());
        // Form body built by hand: reqwest's `form` feature isn't enabled.
        let mut body = Url::parse("http://x/").expect("static URL");
        body.query_pairs_mut().extend_pairs(form);
        let base = clerk_base(&self.cfg);
        let resp = self
            .http
            .post(format!("{base}/oauth/token"))
            .header(
                reqwest::header::CONTENT_TYPE,
                "application/x-www-form-urlencoded",
            )
            .body(body.query().unwrap_or("").to_string())
            .send()
            .await
            .map_err(net)?;
        let status = resp.status();
        if matches!(status.as_u16(), 400 | 401) {
            return Ok(None);
        }
        let text = resp.text().await.map_err(net)?;
        if !status.is_success() {
            return Err(SyncError::Server(format!("clerk token: {status}")));
        }
        let v: Value = serde_json::from_str(&text)
            .map_err(|e| SyncError::Server(format!("clerk token: bad reply: {e}")))?;
        let access = v["access_token"]
            .as_str()
            .ok_or_else(|| SyncError::Server("clerk token: no access_token".into()))?
            .to_string();
        let info: Value = self
            .http
            .get(format!("{base}/oauth/userinfo"))
            .bearer_auth(&access)
            .send()
            .await
            .map_err(net)?
            .error_for_status()
            .map_err(|e| SyncError::Server(format!("clerk userinfo: {e}")))?
            .text()
            .await
            .map_err(net)
            .and_then(|t| {
                serde_json::from_str(&t)
                    .map_err(|e| SyncError::Server(format!("clerk userinfo: {e}")))
            })?;
        Ok(Some(Tokens {
            access,
            refresh: v["refresh_token"].as_str().map(String::from),
            expires_at: now_s() + v["expires_in"].as_i64().unwrap_or(0),
            email: info["email"].as_str().map(String::from),
            sync_flag: info["public_metadata"]["sync"].as_bool(),
        }))
    }
}

#[async_trait]
impl TokenSource for ClerkAuth {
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
        let client_id = self.cfg.clerk_client_id.clone();
        let fresh = self
            .token_call(&[
                ("grant_type", "refresh_token"),
                ("refresh_token", &refresh),
                ("client_id", &client_id),
            ])
            .await?;
        let Some(mut fresh) = fresh else {
            secret_delete(&self.db, TOKENS)?;
            *cache = None;
            return Err(SyncError::Unauthorized);
        };
        // Clerk may not rotate the refresh token; keep the old one then.
        fresh.refresh = fresh.refresh.or(Some(refresh));
        self.save(&fresh)?;
        let access = fresh.access.clone();
        *cache = Some(fresh);
        Ok(access)
    }
}
