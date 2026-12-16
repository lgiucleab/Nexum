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

/// How long the first callback's response is held for the app's verdict.
const RESULT_WAIT: Duration = Duration::from_secs(30);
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

/// The identity provider the user picked in the app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Github,
    Google,
}

impl Provider {
    /// The value the login page's `provider` query takes.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Github => "github",
            Self::Google => "google",
        }
    }
}

/// The browser URL that starts sign-in. With a `provider` the login page
/// skips its chooser, and `prompt=login` makes the provider ask for the
/// account again instead of reusing the browser's session.
pub fn sign_in_url(
    cfg: &SyncConfig,
    challenge: &str,
    state: &str,
    port: u16,
    provider: Option<Provider>,
) -> Url {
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
    if let Some(p) = provider {
        url.query_pairs_mut()
            .append_pair("provider", p.as_str())
            .append_pair("prompt", "login");
    }
    url
}

/// Empties `slot` only if its sender's receiver is gone, i.e. it belongs to the
/// sign-in that just finished. A newer sign-in's sender (still listened to)
/// stays, so Cancel keeps working for it.
pub fn clear_if_closed(slot: &mut Option<oneshot::Sender<()>>) {
    if slot.as_ref().is_some_and(|tx| tx.is_closed()) {
        *slot = None;
    }
}

/// Waits for the browser callback, or for an explicit cancel. A dropped
/// cancel sender is not a cancel (a newer sign-in replaced it). On cancel
/// `rx` is dropped, which stops the loopback listener.
pub async fn await_callback(
    rx: oneshot::Receiver<(Callback, oneshot::Sender<bool>)>,
    cancel: oneshot::Receiver<()>,
) -> Result<(Callback, oneshot::Sender<bool>), SyncError> {
    let cancelled = async {
        if cancel.await.is_err() {
            std::future::pending::<()>().await;
        }
    };
    tokio::select! {
        // The listener drops the sender when it times out.
        r = rx => r.map_err(|_| SyncError::SignInFailed("timed out".into())),
        () = cancelled => Err(SyncError::Cancelled),
    }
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
    /// The `code`, `state` and `error` in a redirect URL's query.
    pub fn from_url(url: &Url) -> Self {
        let mut cb = Callback::default();
        for (k, v) in url.query_pairs() {
            match &*k {
                "code" => cb.code = Some(v.into_owned()),
                "state" => cb.state = Some(v.into_owned()),
                "error" => cb.error = Some(v.into_owned()),
                _ => {}
            }
        }
        cb
    }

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

/// The translated texts of the two result pages (the frontend owns the
/// strings, so the listener takes them as arguments).
#[derive(Debug, Clone)]
pub struct ResultTexts {
    /// Heading when sign-in worked.
    pub approved: String,
    /// The line under it ("You can close this tab ...").
    pub close: String,
    /// Heading when it didn't.
    pub refused: String,
    /// The line under it ("... try again").
    pub retry: String,
}

/// The result page: the template filled with HTML-escaped texts.
fn result_page(approved: bool, texts: &ResultTexts) -> String {
    let (class, icon, heading, line) = if approved {
        ("ok", "M6 12.5l4 4 8-9", &texts.approved, &texts.close)
    } else {
        ("bad", "M7 7l10 10M17 7L7 17", &texts.refused, &texts.retry)
    };
    // `{{LINE}}` first and once: the heading comes earlier in the template,
    // so text that looks like a placeholder can't be expanded by the next step.
    include_str!("result_page.html")
        .replace("{{CLASS}}", class)
        .replace("{{ICON}}", icon)
        .replacen("{{LINE}}", &escape_html(line), 1)
        .replacen("{{HEADING}}", &escape_html(heading), 1)
}

/// Listens on 127.0.0.1 only, on the first free port in `ports` (`0..=0` =
/// any port), for one `GET /callback`. Other paths get 404. The first
/// callback is sent with a responder and its HTTP response is held until the
/// app answers: `true` shows the approved page; `false`, a dropped responder
/// or `RESULT_WAIT` shows the refused one. Repeats get the same final page
/// for `CALLBACK_LINGER`. Gives up after `SIGN_IN_TIMEOUT` (the receiver then
/// errors).
pub async fn listen_once(
    ports: RangeInclusive<u16>,
    texts: ResultTexts,
) -> Result<
    (
        SocketAddr,
        oneshot::Receiver<(Callback, oneshot::Sender<bool>)>,
    ),
    SyncError,
> {
    let mut listener = None;
    for port in ports {
        if let Ok(l) = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
            listener = Some(l);
            break;
        }
    }
    let listener = listener.ok_or_else(|| SyncError::SignInFailed("no free port".into()))?;
    let addr = listener.local_addr()?;
    let (mut tx, rx) = oneshot::channel();
    tokio::spawn(async move {
        let first = tokio::time::timeout(SIGN_IN_TIMEOUT, async {
            loop {
                // Stop (freeing the port) as soon as the app stops waiting.
                let hit = tokio::select! {
                    h = accept_callback(&listener) => h,
                    () = tx.closed() => return None,
                };
                if hit.is_some() {
                    return hit;
                }
            }
        })
        .await;
        let Ok(Some((mut sock, cb))) = first else {
            return;
        };
        let (answer_tx, answer_rx) = oneshot::channel();
        if tx.send((cb, answer_tx)).is_err() {
            return;
        }
        // The sequential accept loop is fine here: other requests queue in
        // the backlog for at most RESULT_WAIT.
        let approved = matches!(
            tokio::time::timeout(RESULT_WAIT, answer_rx).await,
            Ok(Ok(true))
        );
        let page = result_page(approved, &texts);
        respond(&mut sock, &page).await;
        // Browsers sometimes load the redirect twice (a prefetch, then the
        // real navigation): keep answering with the same page for a while.
        // Only the first code is used.
        let _ = tokio::time::timeout(CALLBACK_LINGER, async {
            loop {
                if let Some((mut s, _)) = accept_callback(&listener).await {
                    respond(&mut s, &page).await;
                }
            }
        })
        .await;
    });
    Ok((addr, rx))
}

/// Accepts one connection. A `/callback` request returns its socket (still
/// unanswered) and query; anything else gets 404 and `None`.
async fn accept_callback(listener: &TcpListener) -> Option<(tokio::net::TcpStream, Callback)> {
    let (mut sock, _) = listener.accept().await.ok()?;
    let target = read_target(&mut sock).await?;
    let url = Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    if url.path() != "/callback" {
        let _ = sock
            .write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
            .await;
        return None;
    }
    Some((sock, Callback::from_url(&url)))
}

/// Writes `page` as a 200 HTML response.
async fn respond(sock: &mut tokio::net::TcpStream, page: &str) {
    let resp = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{page}",
        page.len()
    );
    let _ = sock.write_all(resp.as_bytes()).await;
    // Close now: the client reads until EOF and must not wait for the linger.
    let _ = sock.shutdown().await;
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
    /// The account id (userinfo `sub`); `None` for tokens stored by older versions.
    pub sub: Option<String>,
}

/// The signed-in user's profile fields.
pub struct Identity {
    /// The account id; `None` for tokens stored by older versions.
    pub sub: Option<String>,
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
            "profile": self.profile_known, "sub": self.sub,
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
            sub: v["sub"].as_str().map(String::from),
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
    /// The HTTP client (shared with the billing calls).
    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    pub fn config(&self) -> &SyncConfig {
        &self.cfg
    }

    /// Trades the callback's `code` for tokens (redirect on `port`), reads the
    /// user's email, and stores them: the user is signed in. `before_save`
    /// gets the account id (`None` from older servers) under the token lock,
    /// before the tokens are stored or readable: a sync cycle can't pair the
    /// new account's token with keys the check is about to drop. If it fails,
    /// nothing is stored.
    pub async fn exchange(
        &self,
        code: &str,
        verifier: &str,
        port: u16,
        before_save: impl FnOnce(Option<&str>) -> Result<(), SyncError>,
    ) -> Result<(), SyncError> {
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
        before_save(tokens.sub.as_deref())?;
        self.save(&tokens)?;
        *cache = Some(tokens);
        Ok(())
    }

    /// Asks the server to email a 6-digit sign-in code to `email`, written in
    /// `lang` (`en` or `es`).
    pub async fn send_email_code(&self, email: &str, lang: &str) -> Result<(), SyncError> {
        let url = format!("{}/email/send", self.cfg.base());
        let resp = self
            .http
            .post(url)
            .json(&json!({ "email": email, "lang": lang }))
            .send()
            .await
            .map_err(|e| SyncError::Network(e.to_string()))?;
        match resp.status().as_u16() {
            200..=299 => Ok(()),
            400 => Err(SyncError::EmailCode("sync.bad_email")),
            429 => Err(SyncError::EmailCode("sync.too_many_tries")),
            502 => Err(SyncError::EmailCode("sync.email_failed")),
            s => Err(SyncError::Server(format!("email code: {s}"))),
        }
    }

    /// Signs in with the emailed code, without a browser: the server checks
    /// the code and answers the app's own authorize request (PKCE) with the
    /// loopback redirect, whose code is exchanged as after a browser sign-in.
    /// `before_save` as in [`AppAuth::exchange`].
    pub async fn sign_in_with_email_code(
        &self,
        email: &str,
        otp: &str,
        before_save: impl FnOnce(Option<&str>) -> Result<(), SyncError>,
    ) -> Result<(), SyncError> {
        let (verifier, challenge) = pkce();
        let st = random_state();
        // Nothing listens on this port: the redirect comes back in the reply.
        let port = *REDIRECT_PORTS.start();
        let authorize = sign_in_url(&self.cfg, &challenge, &st, port, None);
        let resp = self
            .http
            .post(format!("{}/email/verify", self.cfg.base()))
            .json(&json!({ "email": email, "otp": otp, "authorize": authorize.query() }))
            .send()
            .await
            .map_err(|e| SyncError::Network(e.to_string()))?;
        let status = resp.status();
        let body: Value = resp
            .json()
            .await
            .map_err(|e| SyncError::Server(format!("email sign-in: bad reply: {e}")))?;
        if status == reqwest::StatusCode::BAD_REQUEST {
            return Err(SyncError::EmailCode(match body["message"].as_str() {
                Some("code_expired") => "sync.code_expired",
                Some("too_many_tries") => "sync.too_many_tries",
                Some("bad_code") => "sync.bad_code",
                _ => "sync.sign_in_failed",
            }));
        }
        if !status.is_success() {
            return Err(SyncError::Server(format!("email sign-in: {status}")));
        }
        let location = body["location"]
            .as_str()
            .and_then(|l| Url::parse(l).ok())
            .ok_or_else(|| SyncError::SignInFailed("no redirect".into()))?;
        let code = Callback::from_url(&location).code_for(&st)?;
        self.exchange(&code, &verifier, port, before_save).await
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
            sub: t.sub,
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
                sub: None,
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
            sub: info["sub"].as_str().map(String::from),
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
        let (email, name, picture, profile_known, sub) = (
            t.email.clone(),
            t.name.clone(),
            t.picture.clone(),
            t.profile_known,
            t.sub.clone(),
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
        fresh.sub = sub;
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
        assert!(t.name.is_none() && t.picture.is_none() && !t.profile_known && t.sub.is_none());
        // A re-save (the hourly refresh) must not make an old store look current.
        let again = Tokens::from_bytes(&t.to_bytes()).unwrap();
        assert!(!again.profile_known);
        let mut fresh = again;
        fresh.profile_known = true;
        assert!(Tokens::from_bytes(&fresh.to_bytes()).unwrap().profile_known);
    }

    fn texts() -> ResultTexts {
        ResultTexts {
            approved: "You're signed in to Nexum".into(),
            close: "Close <this> tab".into(),
            refused: "Sign-in didn't go through".into(),
            retry: "Try again.".into(),
        }
    }

    /// `GET <target>` against the listener; returns the whole response.
    async fn hit(addr: SocketAddr, target: &str) -> String {
        let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
        s.write_all(format!("GET {target} HTTP/1.1\r\nhost: x\r\n\r\n").as_bytes())
            .await
            .unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        out
    }

    #[test]
    fn email_redirect_gives_the_code_only_for_our_state() {
        let url = Url::parse("http://127.0.0.1:53682/callback?code=abc&state=st").unwrap();
        assert_eq!(Callback::from_url(&url).code_for("st").unwrap(), "abc");
        assert!(Callback::from_url(&url).code_for("other").is_err());
        let refused = Url::parse("http://127.0.0.1:53682/callback?error=access_denied").unwrap();
        assert!(Callback::from_url(&refused).code_for("st").is_err());
    }

    #[tokio::test]
    async fn listen_once_approved_after_exchange() {
        let (addr, rx) = listen_once(0..=0, texts()).await.unwrap();
        let page = tokio::spawn(hit(addr, "/callback?code=c&state=s"));
        let (cb, answer) = rx.await.unwrap();
        assert_eq!(cb.code_for("s").unwrap(), "c");
        answer.send(true).unwrap();
        let body = page.await.unwrap();
        assert!(body.contains("signed in to Nexum"), "{body}");
        assert!(body.contains("Close &lt;this&gt; tab"), "escaped: {body}");
    }

    #[tokio::test]
    async fn listen_once_refused_on_error() {
        let (addr, rx) = listen_once(0..=0, texts()).await.unwrap();
        let page = tokio::spawn(hit(addr, "/callback?error=access_denied"));
        let (_, answer) = rx.await.unwrap();
        answer.send(false).unwrap();
        let page = page.await.unwrap();
        assert!(page.contains("didn't go through"));
        // The cross draws itself like the check (inside the motion-ok block).
        let motion = page.split("no-preference").nth(1).unwrap();
        assert!(motion.contains(".ic.bad svg"), "cross has the draw rule");
    }

    #[tokio::test]
    async fn listen_once_repeat_gets_final_page() {
        let (addr, rx) = listen_once(0..=0, texts()).await.unwrap();
        let first = tokio::spawn(hit(addr, "/callback?code=a&state=s"));
        let (_, answer) = rx.await.unwrap();
        answer.send(true).unwrap();
        assert!(first.await.unwrap().contains("signed in to Nexum"));
        let again = hit(addr, "/callback?code=b&state=s").await;
        assert!(again.contains("signed in to Nexum"), "{again}");
    }

    #[tokio::test]
    async fn listen_once_timeout_shows_refused() {
        let (addr, rx) = listen_once(0..=0, texts()).await.unwrap();
        let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
        s.write_all(b"GET /callback?code=c&state=s HTTP/1.1\r\nhost: x\r\n\r\n")
            .await
            .unwrap();
        let (_, _answer) = rx.await.unwrap();
        // Pause only now, so no earlier timeout (request read, sign-in) can
        // fire early; holding the responder, the clock jumps past RESULT_WAIT.
        tokio::time::pause();
        let mut page = String::new();
        s.read_to_string(&mut page).await.unwrap();
        assert!(page.contains("didn't go through"), "{page}");
    }

    #[test]
    fn result_page_has_no_external_urls() {
        for approved in [true, false] {
            let page = result_page(approved, &texts());
            assert!(!page.contains("http://") && !page.contains("https://"));
            assert!(!page.contains("<script"));
            assert!(!page.contains("{{"), "every placeholder is filled");
        }
    }
}
