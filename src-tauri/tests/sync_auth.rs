//! Nexum account sign-in (`sync::auth`) against a fake Better Auth OAuth
//! provider served from an in-process listener: the loopback callback, token
//! exchange and refresh (both carrying the sync API `resource`), and sign-out
//! with revocation.

use std::net::{IpAddr, SocketAddr, TcpStream, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nexum_lib::projects;
use nexum_lib::storage::Db;
use nexum_lib::sync::SyncError;
use nexum_lib::sync::auth::{
    AppAuth, Provider as SignInProvider, ResultTexts, await_callback, clear_if_closed, listen_once,
    pkce, sign_in_url,
};
use nexum_lib::sync::commands::{SyncParts, status_of, sync_status_of};
use nexum_lib::sync::transport::{CloudflareTransport, SyncConfig, TokenSource};
use nexum_lib::sync::{secret_get, secret_put};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const KEY: [u8; 32] = [7; 32];

/// What the fake provider answers and counts.
#[derive(Default)]
struct Provider {
    /// `expires_in` for the token the code exchange returns.
    first_expires_in: i64,
    /// Refresh-token grants served.
    refreshes: u32,
    /// Revocations received (the revoked token's value).
    revoked: Vec<String>,
    /// Answer revoke with 500.
    revoke_fails: bool,
    /// Answer userinfo with 500.
    userinfo_fails: bool,
    /// How long the refresh-token grant waits before answering.
    refresh_delay: Duration,
}

/// Starts a fake provider (Better Auth's token, userinfo and revoke paths) and returns its base URL.
async fn fake_provider(state: Arc<Mutex<Provider>>) -> String {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    let resource_want = format!("{base}/v1");
    tokio::spawn(async move {
        loop {
            let (mut s, _) = l.accept().await.unwrap();
            let state = state.clone();
            let resource_want = resource_want.clone();
            tokio::spawn(async move {
                let req = read_request(&mut s).await;
                let (head, body) = req.split_once("\r\n\r\n").unwrap_or((&req, ""));
                let path = head.split_whitespace().nth(1).unwrap_or("");
                let form: std::collections::HashMap<String, String> =
                    reqwest::Url::parse(&format!("http://x/?{body}"))
                        .unwrap()
                        .query_pairs()
                        .into_owned()
                        .collect();
                let delay = state.lock().unwrap().refresh_delay;
                if path == "/api/auth/oauth2/token"
                    && form.get("grant_type").map(String::as_str) == Some("refresh_token")
                {
                    tokio::time::sleep(delay).await;
                }
                let reply = {
                    let mut c = state.lock().unwrap();
                    // Token grants must name the sync API as their resource.
                    let resource =
                        form.get("resource").map(String::as_str) == Some(resource_want.as_str());
                    match (path, form.get("grant_type").map(String::as_str)) {
                        ("/api/auth/oauth2/token", Some("authorization_code"))
                            if resource
                                && form.get("code").map(String::as_str) == Some("good")
                                && form.contains_key("code_verifier") =>
                        {
                            json!({"access_token": "a1", "refresh_token": "r1",
                                   "expires_in": c.first_expires_in, "token_type": "bearer"})
                        }
                        ("/api/auth/oauth2/token", Some("refresh_token"))
                            if resource
                                && form.get("refresh_token").map(String::as_str) == Some("r1") =>
                        {
                            c.refreshes += 1;
                            json!({"access_token": "a2", "refresh_token": "r2",
                                   "expires_in": 3600, "token_type": "bearer"})
                        }
                        ("/api/auth/oauth2/userinfo", _) if c.userinfo_fails => json!("fail"),
                        ("/api/auth/oauth2/userinfo", _) => {
                            json!({"email": "user@example.com", "sub": "user-1"})
                        }
                        ("/api/auth/oauth2/revoke", _) if c.revoke_fails => json!("fail"),
                        ("/api/auth/oauth2/revoke", _) => {
                            c.revoked
                                .push(form.get("token").cloned().unwrap_or_default());
                            json!({})
                        }
                        _ => Value::Null,
                    }
                };
                let (status, body) = if reply == json!("fail") {
                    ("500 Internal Server Error", "{}".to_string())
                } else if reply.is_null() {
                    (
                        "400 Bad Request",
                        r#"{"error":"invalid_grant"}"#.to_string(),
                    )
                } else {
                    ("200 OK", reply.to_string())
                };
                let resp = format!(
                    "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = s.write_all(resp.as_bytes()).await;
            });
        }
    });
    base
}

/// Reads one HTTP request (headers plus a `content-length` body).
async fn read_request(s: &mut tokio::net::TcpStream) -> String {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        let n = s.read(&mut chunk).await.unwrap();
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        let text = String::from_utf8_lossy(&buf).to_string();
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let len = head
                .lines()
                .find_map(|l| {
                    let (k, v) = l.split_once(':')?;
                    k.eq_ignore_ascii_case("content-length")
                        .then(|| v.trim().parse::<usize>().ok())?
                })
                .unwrap_or(0);
            if body.len() >= len {
                return text;
            }
        }
    }
    String::from_utf8_lossy(&buf).to_string()
}

fn config(base: &str) -> SyncConfig {
    SyncConfig {
        sync_url: base.into(),
        client_id: "nexum-desktop".into(),
    }
}

fn db() -> (tempfile::TempDir, Arc<Db>) {
    let d = tempfile::tempdir().unwrap();
    let db = Db::open(&d.path().join("n.db"), &KEY).unwrap();
    (d, Arc::new(db))
}

/// Signs in through the fake provider with code `good`.
async fn signed_in(
    provider: Provider,
) -> (tempfile::TempDir, Arc<Db>, AppAuth, Arc<Mutex<Provider>>) {
    let state = Arc::new(Mutex::new(provider));
    let base = fake_provider(state.clone()).await;
    let (d, db) = db();
    let auth = AppAuth::new(config(&base), db.clone()).unwrap();
    auth.exchange("good", "verifier", 1234, |_| Ok(()))
        .await
        .unwrap();
    (d, db, auth, state)
}

/// Sends `GET <target>` to the loopback listener and returns the response text.
async fn hit(addr: SocketAddr, target: &str) -> String {
    let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
    s.write_all(format!("GET {target} HTTP/1.1\r\nhost: x\r\n\r\n").as_bytes())
        .await
        .unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).await.unwrap();
    out
}

/// Result-page texts; `close` is the line the escaping test looks for.
fn texts(close: &str) -> ResultTexts {
    ResultTexts {
        approved: "Signed in".into(),
        close: close.into(),
        refused: "Refused".into(),
        retry: "Try again".into(),
    }
}

#[tokio::test]
async fn callback_with_wrong_state_is_rejected() {
    let (addr, rx) = listen_once(0..=0, texts("Close <this> tab")).await.unwrap();
    // Unrelated requests (a favicon) don't end the wait.
    assert!(hit(addr, "/favicon.ico").await.starts_with("HTTP/1.1 404"));
    let page = tokio::spawn(hit(addr, "/callback?code=good&state=forged"));
    let (cb, answer) = rx.await.unwrap();
    assert_eq!(
        cb.code_for("expected").err().map(|e| e.to_string()),
        Some(SyncError::SignInFailed("state mismatch".into()).to_string())
    );
    answer.send(false).unwrap();
    let page = page.await.unwrap();
    assert!(page.starts_with("HTTP/1.1 200"));
    assert!(page.contains("Refused"), "{page}");
}

#[tokio::test]
async fn callback_with_right_state_gives_the_code() {
    let (addr, rx) = listen_once(0..=0, texts("ok")).await.unwrap();
    let page = tokio::spawn(hit(addr, "/callback?code=good&state=s1"));
    let (cb, answer) = rx.await.unwrap();
    assert_eq!(cb.code_for("s1").unwrap(), "good");
    answer.send(true).unwrap();
    page.await.unwrap();
}

#[tokio::test]
async fn repeated_callback_still_gets_the_page_and_first_code_wins() {
    // Browsers sometimes load the redirect twice (a prefetch, then the real
    // navigation); the second load must not hit a closed port.
    let (addr, rx) = listen_once(0..=0, texts("Close this tab")).await.unwrap();
    let first = tokio::spawn(hit(addr, "/callback?code=first&state=s1"));
    let (cb, answer) = rx.await.unwrap();
    answer.send(true).unwrap();
    first.await.unwrap();
    let again = hit(addr, "/callback?code=second&state=s1").await;
    assert!(again.starts_with("HTTP/1.1 200"), "{again}");
    assert!(again.contains("Close this tab"));
    assert_eq!(cb.code_for("s1").unwrap(), "first");
}

#[tokio::test]
async fn listener_binds_loopback_only() {
    let (addr, _rx) = listen_once(0..=0, texts("ok")).await.unwrap();
    assert!(addr.ip().is_loopback());
    // If this machine has a non-loopback address, the port is closed there.
    // (UDP "connect" picks the outgoing interface without sending anything.)
    let lan = UdpSocket::bind("0.0.0.0:0")
        .and_then(|u| u.connect("192.0.2.1:9").map(|_| u))
        .and_then(|u| u.local_addr())
        .map(|a| a.ip())
        .ok()
        .filter(|ip: &IpAddr| !ip.is_loopback() && !ip.is_unspecified());
    if let Some(ip) = lan {
        let r =
            TcpStream::connect_timeout(&SocketAddr::new(ip, addr.port()), Duration::from_secs(1));
        assert!(r.is_err(), "listener reachable on {ip}");
    }
}

#[test]
fn sign_in_url_carries_pkce_resource_and_loopback_redirect() {
    let (verifier, challenge) = pkce();
    assert!(verifier.len() >= 43, "RFC 7636 minimum");
    assert_ne!(verifier, challenge);
    let url = sign_in_url(
        &config("https://sync.example.com/"),
        &challenge,
        "st",
        4321,
        None,
    );
    let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(url.host_str(), Some("sync.example.com"));
    assert_eq!(url.path(), "/api/auth/oauth2/authorize");
    assert_eq!(q["client_id"], "nexum-desktop");
    assert_eq!(q["response_type"], "code");
    assert_eq!(q["scope"], "openid email profile offline_access");
    assert_eq!(q["resource"], "https://sync.example.com/v1");
    assert_eq!(q["code_challenge"], challenge);
    assert_eq!(q["code_challenge_method"], "S256");
    assert_eq!(q["state"], "st");
    assert_eq!(q["redirect_uri"], "http://127.0.0.1:4321/callback");
}

#[test]
fn config_needs_both_keys() {
    assert!(SyncConfig::parse("sync_url = \"https://x\"\nclient_id = \"c\"\n").is_ok());
    assert!(matches!(
        SyncConfig::parse("sync_url = \"https://x\"\nclient_id = \"\"\n"),
        Err(SyncError::NotConfigured)
    ));
    assert!(matches!(
        SyncConfig::parse("client_id = \"c\"\n"),
        Err(SyncError::NotConfigured)
    ));
}

#[tokio::test]
async fn token_refreshes_before_expiry() {
    // 30 s left is inside the 60 s margin: the first call refreshes.
    let (_d, _db, auth, fake) = signed_in(Provider {
        first_expires_in: 30,
        ..Default::default()
    })
    .await;
    assert_eq!(auth.token().await.unwrap(), "a2");
    assert_eq!(auth.token().await.unwrap(), "a2");
    assert_eq!(
        fake.lock().unwrap().refreshes,
        1,
        "one refresh, then cached"
    );
}

#[tokio::test]
async fn refresh_does_not_depend_on_userinfo_and_keeps_the_email() {
    // The server has already rotated the refresh token when it answers; a
    // userinfo failure after that must not lose the new tokens.
    let (_d, db, auth, fake) = signed_in(Provider {
        first_expires_in: 30,
        ..Default::default()
    })
    .await;
    fake.lock().unwrap().userinfo_fails = true;
    assert_eq!(auth.token().await.unwrap(), "a2");
    let again = AppAuth::new(auth.config().clone(), db).unwrap();
    assert_eq!(again.token().await.unwrap(), "a2", "r2 and a2 were stored");
    assert_eq!(
        again.status().await.unwrap().email.as_deref(),
        Some("user@example.com")
    );
    let id = again.identity().await.unwrap().unwrap();
    assert_eq!(
        id.sub.as_deref(),
        Some("user-1"),
        "the account id survives a refresh"
    );
}

#[tokio::test]
async fn fresh_token_is_not_refreshed_and_survives_restart() {
    let (_d, db, auth, fake) = signed_in(Provider {
        first_expires_in: 3600,
        ..Default::default()
    })
    .await;
    assert_eq!(auth.token().await.unwrap(), "a1");
    // A new AppAuth on the same database (an app restart) is still signed in.
    let again = AppAuth::new(auth.config().clone(), db).unwrap();
    assert_eq!(again.token().await.unwrap(), "a1");
    assert_eq!(fake.lock().unwrap().refreshes, 0);
}

#[tokio::test]
async fn status_shows_email_and_signed_in_is_enabled() {
    let (_d, _db, auth, _) = signed_in(Provider {
        first_expires_in: 3600,
        ..Default::default()
    })
    .await;
    let s = auth.status().await.unwrap();
    assert!(s.signed_in);
    assert!(s.enabled);
    assert_eq!(s.email.as_deref(), Some("user@example.com"));
}

#[tokio::test]
async fn sign_out_revokes_the_refresh_token() {
    let (_d, _db, auth, fake) = signed_in(Provider {
        first_expires_in: 3600,
        ..Default::default()
    })
    .await;
    auth.sign_out().await.unwrap();
    assert_eq!(fake.lock().unwrap().revoked, vec!["r1".to_string()]);
}

#[tokio::test]
async fn sign_out_forgets_even_if_revoke_fails() {
    let (_d, _db, auth, _) = signed_in(Provider {
        first_expires_in: 3600,
        revoke_fails: true,
        ..Default::default()
    })
    .await;
    auth.sign_out().await.unwrap();
    assert!(matches!(auth.token().await, Err(SyncError::Unauthorized)));
}

#[tokio::test]
async fn sign_out_clears_tokens_and_keeps_local_data() {
    let (_d, db, auth, _) = signed_in(Provider {
        first_expires_in: 3600,
        ..Default::default()
    })
    .await;
    let p = projects::add(&db, std::path::Path::new("/tmp/mine")).unwrap();
    secret_put(&db, "device_keys", b"k").unwrap();

    auth.sign_out().await.unwrap();

    assert!(matches!(auth.token().await, Err(SyncError::Unauthorized)));
    assert!(!auth.status().await.unwrap().signed_in);
    let again = AppAuth::new(auth.config().clone(), db.clone()).unwrap();
    assert!(matches!(again.token().await, Err(SyncError::Unauthorized)));
    assert_eq!(projects::list(&db).unwrap(), vec![p]);
    assert_eq!(
        secret_get(&db, "device_keys").unwrap().as_deref(),
        Some(&b"k"[..])
    );
}

#[test]
fn sign_in_url_with_provider_adds_hint_and_prompt_login() {
    let url = sign_in_url(
        &config("https://sync.example.com/"),
        "c",
        "st",
        4321,
        Some(SignInProvider::Github),
    );
    let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(q["provider"], "github");
    assert_eq!(q["prompt"], "login");
}

#[test]
fn sign_in_url_without_provider_has_neither() {
    let url = sign_in_url(&config("https://sync.example.com/"), "c", "st", 4321, None);
    let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert!(!q.contains_key("provider") && !q.contains_key("prompt"));
}

#[tokio::test]
async fn cancelled_sign_in_ignores_late_code() {
    let (addr, rx) = listen_once(0..=0, texts("ok")).await.unwrap();
    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
    cancel_tx.send(()).unwrap();
    let r = await_callback(rx, cancel_rx).await;
    assert!(matches!(r, Err(SyncError::Cancelled)));
    // The receiver is gone: a late callback is never approved. Give the
    // listener task a moment to notice, then the connect fails or the socket
    // closes without the approved page.
    tokio::time::sleep(Duration::from_millis(100)).await;
    if let Ok(mut sock) = tokio::net::TcpStream::connect(addr).await {
        let _ = sock
            .write_all(b"GET /callback?code=late&state=s1 HTTP/1.1\r\nhost: x\r\n\r\n")
            .await;
        let mut out = String::new();
        let _ = tokio::time::timeout(Duration::from_secs(2), sock.read_to_string(&mut out)).await;
        assert!(!out.contains("Signed in"), "{out}");
    }
}

#[tokio::test]
async fn dropped_cancel_sender_is_not_a_cancel() {
    let (addr, rx) = listen_once(0..=0, texts("ok")).await.unwrap();
    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel::<()>();
    drop(cancel_tx);
    let page = tokio::spawn(hit(addr, "/callback?code=good&state=s1"));
    let (cb, answer) = await_callback(rx, cancel_rx).await.unwrap();
    assert_eq!(cb.code_for("s1").unwrap(), "good");
    answer.send(true).unwrap();
    page.await.unwrap();
}

#[test]
fn finished_sign_in_clears_only_its_own_cancel() {
    // A's receiver is gone (A finished); B replaced A's sender in the slot.
    let (a_tx, a_rx) = tokio::sync::oneshot::channel::<()>();
    let (b_tx, _b_rx) = tokio::sync::oneshot::channel::<()>();
    drop(a_tx);
    drop(a_rx);
    let mut slot = Some(b_tx);
    clear_if_closed(&mut slot);
    assert!(slot.is_some(), "B's sender must survive A finishing");
    // B finishes too: its receiver is dropped, so the slot is cleared.
    let (c_tx, c_rx) = tokio::sync::oneshot::channel::<()>();
    drop(c_rx);
    let mut slot = Some(c_tx);
    clear_if_closed(&mut slot);
    assert!(slot.is_none());
}

/// Offline (the sync server can't be reached), a signed-in device that isn't
/// set up still gets its status, with "has data" unknown.
#[tokio::test]
async fn status_without_server_is_local() {
    let closed = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}", l.local_addr().unwrap())
    };
    let (d, db) = db();
    let tokens = json!({"access": "a", "refresh": null, "expires_at": i64::MAX / 2,
                        "email": "user@example.com", "sub": "user-1"});
    secret_put(&db, "session_tokens", tokens.to_string().as_bytes()).unwrap();
    let auth = Arc::new(AppAuth::new(config(&closed), db.clone()).unwrap());
    let transport =
        Arc::new(CloudflareTransport::new(auth.config(), Box::new(auth.clone())).unwrap());
    let parts = SyncParts::build(db, d.path().to_path_buf(), auth, transport);

    let s = status_of(&parts).await.unwrap();
    assert!(s.auth.signed_in);
    assert!(!s.device_ready);
    assert_eq!(s.account_has_data, None);
    // The sign-in screen links to the server's privacy page.
    assert_eq!(s.sync_url.as_deref(), Some(closed.as_str()));
}

/// The account check runs with the new account id before the new tokens are
/// stored or readable, so no sync cycle can pair them with the old keys; a
/// failed check leaves the user signed out.
#[tokio::test]
async fn bind_runs_before_tokens_are_visible() {
    let state = Arc::new(Mutex::new(Provider {
        first_expires_in: 3600,
        ..Default::default()
    }));
    let base = fake_provider(state).await;
    let (_d, db) = db();
    let auth = AppAuth::new(config(&base), db.clone()).unwrap();

    let failed = auth
        .exchange("good", "verifier", 1234, |sub| {
            assert_eq!(sub, Some("user-1"));
            assert!(secret_get(&db, "session_tokens").unwrap().is_none());
            Err(SyncError::Invalid("check failed".into()))
        })
        .await;
    assert!(failed.is_err());
    assert!(!auth.status().await.unwrap().signed_in);
    assert!(secret_get(&db, "session_tokens").unwrap().is_none());

    let mut ran = false;
    auth.exchange("good", "verifier", 1234, |_| {
        ran = true;
        Ok(())
    })
    .await
    .unwrap();
    assert!(ran);
    assert!(auth.status().await.unwrap().signed_in);
}

/// Parts for a signed-in device that isn't set up, with `tokens` stored and
/// both the provider and the sync API at `base`.
fn parts_with(base: &str, tokens: Value) -> (tempfile::TempDir, Arc<Db>, SyncParts) {
    let (d, db) = db();
    secret_put(&db, "session_tokens", tokens.to_string().as_bytes()).unwrap();
    let auth = Arc::new(AppAuth::new(config(base), db.clone()).unwrap());
    let transport =
        Arc::new(CloudflareTransport::new(auth.config(), Box::new(auth.clone())).unwrap());
    let parts = SyncParts::build(db.clone(), d.path().to_path_buf(), auth, transport);
    (d, db, parts)
}

/// A refused refresh (the account was deleted elsewhere, or the refresh token
/// expired) makes the status signed out, so the sign-in screen shows.
#[tokio::test]
async fn sync_status_after_a_refused_refresh_is_signed_out() {
    let base = fake_provider(Arc::new(Mutex::new(Provider::default()))).await;
    // Expired access token; the provider refuses this refresh token.
    let tokens = json!({"access": "a", "refresh": "refused", "expires_at": 0,
                        "email": "user@example.com", "sub": "user-1"});
    let (_d, _db, parts) = parts_with(&base, tokens);

    let s = sync_status_of(&parts).await.unwrap();
    assert!(!s.auth.signed_in);
    assert!(!s.auth.enabled);
    assert_eq!(s.account_has_data, None);
}

/// A sync server that accepts but never answers doesn't hold the status (and
/// the window, which waits for it) for long: "has data" is then unknown.
#[tokio::test]
async fn status_with_a_hanging_server_returns_soon() {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move {
        let mut held = Vec::new();
        loop {
            let (s, _) = l.accept().await.unwrap();
            held.push(s);
        }
    });
    let tokens = json!({"access": "a", "refresh": null, "expires_at": i64::MAX / 2,
                        "email": "user@example.com", "sub": "user-1"});
    let (_d, _db, parts) = parts_with(&base, tokens);

    let started = std::time::Instant::now();
    let s = status_of(&parts).await.unwrap();
    assert!(
        started.elapsed() < Duration::from_secs(6),
        "{:?}",
        started.elapsed()
    );
    assert!(s.auth.signed_in);
    assert_eq!(s.account_has_data, None);
}

/// A refresh that answers after the status stopped waiting still saves the
/// rotated tokens: the server has already replaced the old refresh token, so
/// dropping the answer would sign the user out at the next refresh.
#[tokio::test]
async fn status_timeout_never_interrupts_a_token_refresh() {
    let state = Arc::new(Mutex::new(Provider {
        refresh_delay: Duration::from_secs(4),
        ..Default::default()
    }));
    let base = fake_provider(state.clone()).await;
    // Expired access token, so the account check refreshes first.
    let tokens = json!({"access": "a", "refresh": "r1", "expires_at": 0,
                        "email": "user@example.com", "sub": "user-1"});
    let (_d, db, parts) = parts_with(&base, tokens);

    let started = std::time::Instant::now();
    let s = status_of(&parts).await.unwrap();
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(s.account_has_data, None);

    // The refresh finishes after the deadline and is saved.
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(state.lock().unwrap().refreshes, 1);
    let stored: Value =
        serde_json::from_slice(&secret_get(&db, "session_tokens").unwrap().unwrap()).unwrap();
    assert_eq!(stored["refresh"], "r2", "{stored}");
}
