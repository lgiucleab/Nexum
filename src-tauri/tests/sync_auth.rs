//! Clerk sign-in (`sync::auth`) against a fake Clerk served from an
//! in-process listener: the loopback callback, token exchange and refresh,
//! the `sync` metadata flag, and sign-out.

use std::net::{IpAddr, SocketAddr, TcpStream, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nexum_lib::projects;
use nexum_lib::storage::Db;
use nexum_lib::sync::SyncError;
use nexum_lib::sync::auth::{ClerkAuth, listen_once, pkce, sign_in_url};
use nexum_lib::sync::transport::{SyncConfig, TokenSource};
use nexum_lib::sync::{secret_get, secret_put};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const KEY: [u8; 32] = [7; 32];

/// What the fake Clerk answers and counts.
#[derive(Default)]
struct Clerk {
    /// `expires_in` for the token the code exchange returns.
    first_expires_in: i64,
    /// `public_metadata` from userinfo.
    metadata: Value,
    /// Refresh-token grants served.
    refreshes: u32,
}

/// Starts a fake Clerk (`/oauth/token`, `/oauth/userinfo`) and returns its base URL.
async fn fake_clerk(state: Arc<Mutex<Clerk>>) -> String {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move {
        loop {
            let (mut s, _) = l.accept().await.unwrap();
            let state = state.clone();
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
                let reply = {
                    let mut c = state.lock().unwrap();
                    match (path, form.get("grant_type").map(String::as_str)) {
                        ("/oauth/token", Some("authorization_code"))
                            if form.get("code").map(String::as_str) == Some("good")
                                && form.contains_key("code_verifier") =>
                        {
                            json!({"access_token": "a1", "refresh_token": "r1",
                                   "expires_in": c.first_expires_in, "token_type": "bearer"})
                        }
                        ("/oauth/token", Some("refresh_token"))
                            if form.get("refresh_token").map(String::as_str) == Some("r1") =>
                        {
                            c.refreshes += 1;
                            json!({"access_token": "a2", "refresh_token": "r2",
                                   "expires_in": 3600, "token_type": "bearer"})
                        }
                        ("/oauth/userinfo", _) => {
                            json!({"email": "user@example.com", "public_metadata": c.metadata})
                        }
                        _ => Value::Null,
                    }
                };
                let (status, body) = if reply.is_null() {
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

fn config(clerk: &str) -> SyncConfig {
    SyncConfig {
        clerk_frontend_api: clerk.into(),
        clerk_client_id: "client".into(),
        supabase_url: "http://127.0.0.1:9".into(),
        supabase_anon_key: "anon".into(),
    }
}

fn db() -> (tempfile::TempDir, Arc<Db>) {
    let d = tempfile::tempdir().unwrap();
    let db = Db::open(&d.path().join("n.db"), &KEY).unwrap();
    (d, Arc::new(db))
}

/// Signs in through the fake Clerk with code `good`.
async fn signed_in(clerk: Clerk) -> (tempfile::TempDir, Arc<Db>, ClerkAuth, Arc<Mutex<Clerk>>) {
    let state = Arc::new(Mutex::new(clerk));
    let base = fake_clerk(state.clone()).await;
    let (d, db) = db();
    let auth = ClerkAuth::new(config(&base), db.clone()).unwrap();
    auth.exchange("good", "verifier", 1234).await.unwrap();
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

#[tokio::test]
async fn callback_with_wrong_state_is_rejected() {
    let (addr, rx) = listen_once(0..=0, "Close <this> tab").await.unwrap();
    // Unrelated requests (a favicon) don't end the wait.
    assert!(hit(addr, "/favicon.ico").await.starts_with("HTTP/1.1 404"));
    let page = hit(addr, "/callback?code=good&state=forged").await;
    assert!(page.starts_with("HTTP/1.1 200"));
    assert!(
        page.contains("Close &lt;this&gt; tab"),
        "text is escaped: {page}"
    );
    let cb = rx.await.unwrap();
    assert_eq!(
        cb.code_for("expected").err().map(|e| e.to_string()),
        Some(SyncError::SignInFailed("state mismatch".into()).to_string())
    );
}

#[tokio::test]
async fn callback_with_right_state_gives_the_code() {
    let (addr, rx) = listen_once(0..=0, "ok").await.unwrap();
    hit(addr, "/callback?code=good&state=s1").await;
    assert_eq!(rx.await.unwrap().code_for("s1").unwrap(), "good");
}

#[tokio::test]
async fn listener_binds_loopback_only() {
    let (addr, _rx) = listen_once(0..=0, "ok").await.unwrap();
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
fn sign_in_url_carries_pkce_and_loopback_redirect() {
    let (verifier, challenge) = pkce();
    assert!(verifier.len() >= 43, "RFC 7636 minimum");
    assert_ne!(verifier, challenge);
    let url = sign_in_url(&config("https://clerk.example.com"), &challenge, "st", 4321);
    let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(url.path(), "/oauth/authorize");
    assert_eq!(q["code_challenge"], challenge);
    assert_eq!(q["code_challenge_method"], "S256");
    assert_eq!(q["state"], "st");
    assert_eq!(q["redirect_uri"], "http://127.0.0.1:4321/callback");
    // A bare host gets https.
    assert_eq!(
        sign_in_url(&config("clerk.example.com"), "c", "s", 1).scheme(),
        "https"
    );
}

#[tokio::test]
async fn token_refreshes_before_expiry() {
    // 30 s left is inside the 60 s margin: the first call refreshes.
    let (_d, _db, auth, clerk) = signed_in(Clerk {
        first_expires_in: 30,
        ..Default::default()
    })
    .await;
    assert_eq!(auth.token().await.unwrap(), "a2");
    assert_eq!(auth.token().await.unwrap(), "a2");
    assert_eq!(
        clerk.lock().unwrap().refreshes,
        1,
        "one refresh, then cached"
    );
}

#[tokio::test]
async fn fresh_token_is_not_refreshed_and_survives_restart() {
    let (_d, db, auth, clerk) = signed_in(Clerk {
        first_expires_in: 3600,
        ..Default::default()
    })
    .await;
    assert_eq!(auth.token().await.unwrap(), "a1");
    // A new ClerkAuth on the same database (an app restart) is still signed in.
    let again = ClerkAuth::new(auth.config().clone(), db).unwrap();
    assert_eq!(again.token().await.unwrap(), "a1");
    assert_eq!(clerk.lock().unwrap().refreshes, 0);
}

#[tokio::test]
async fn sync_flag_false_disables() {
    let (_d, _db, auth, _) = signed_in(Clerk {
        first_expires_in: 3600,
        metadata: json!({"sync": false}),
        ..Default::default()
    })
    .await;
    let s = auth.status().await.unwrap();
    assert!(s.signed_in);
    assert!(!s.enabled);
    assert_eq!(s.email.as_deref(), Some("user@example.com"));
}

#[tokio::test]
async fn sync_flag_absent_allows() {
    let (_d, _db, auth, _) = signed_in(Clerk {
        first_expires_in: 3600,
        metadata: json!({}),
        ..Default::default()
    })
    .await;
    assert!(auth.status().await.unwrap().enabled);
}

#[tokio::test]
async fn sign_out_clears_tokens_and_keeps_local_data() {
    let (_d, db, auth, _) = signed_in(Clerk {
        first_expires_in: 3600,
        ..Default::default()
    })
    .await;
    let p = projects::add(&db, std::path::Path::new("/tmp/mine")).unwrap();
    secret_put(&db, "device_keys", b"k").unwrap();

    auth.sign_out().await.unwrap();

    assert!(matches!(auth.token().await, Err(SyncError::Unauthorized)));
    assert!(!auth.status().await.unwrap().signed_in);
    let again = ClerkAuth::new(auth.config().clone(), db.clone()).unwrap();
    assert!(matches!(again.token().await, Err(SyncError::Unauthorized)));
    assert_eq!(projects::list(&db).unwrap(), vec![p]);
    assert_eq!(
        secret_get(&db, "device_keys").unwrap().as_deref(),
        Some(&b"k"[..])
    );
}
