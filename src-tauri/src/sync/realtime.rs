//! The live "pull now" signal from the sync Worker.
//!
//! The user's `UserSync` object sends the text message `pull` on every open
//! socket whenever a write changes something (see `worker/src/user.ts`).
//! This module keeps one WebSocket open to `/v1/live` with the access token
//! in the handshake, sends `ping` every 30 s (answered `pong` by the runtime
//! without waking the object), reconnects with a fresh token shortly before
//! the token expires or when the server closes the socket (4001 = token
//! expired), backs off exponentially on failures, and yields `()` for each
//! `pull`. It carries no data: the engine pulls. TLS is rustls with the
//! webpki roots, so no OpenSSL or OS certificate store is needed.

use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;

use super::transport::{SyncConfig, TokenSource};

/// Heartbeat interval (keeps proxies from dropping an idle socket).
const HEARTBEAT: Duration = Duration::from_secs(30);
/// First reconnect delay.
pub(crate) const MIN_BACKOFF: Duration = Duration::from_secs(1);
/// Longest reconnect delay.
pub(crate) const MAX_BACKOFF: Duration = Duration::from_secs(60);
/// How long before the token's expiry the socket is reopened with a new one.
const REFRESH_EARLY_SECS: i64 = 60;

/// Starts the ping task and returns its channel. The task stops when the
/// receiver is dropped. Bursts collapse: at most one ping waits.
pub fn realtime(cfg: &SyncConfig, tokens: Arc<dyn TokenSource>) -> mpsc::Receiver<()> {
    let (tx, rx) = mpsc::channel(1);
    let url = socket_url(cfg);
    tokio::spawn(async move {
        let mut backoff = MIN_BACKOFF;
        while !tx.is_closed() {
            if session(&url, tokens.as_ref(), &tx).await {
                // A session that connected resets the backoff.
                backoff = MIN_BACKOFF;
            }
            tokio::select! {
                _ = tokio::time::sleep(backoff) => {}
                _ = tx.closed() => return,
            }
            backoff = (backoff * 2).min(MAX_BACKOFF);
        }
    });
    rx
}

/// One connection, until it drops or its token is about to expire. Returns
/// whether the handshake succeeded. Errors are not logged: they could echo
/// the token.
async fn session(url: &str, tokens: &dyn TokenSource, tx: &mpsc::Sender<()>) -> bool {
    let Ok(token) = tokens.token().await else {
        return false;
    };
    let Ok(mut req) = url.into_client_request() else {
        return false;
    };
    let Ok(auth) = HeaderValue::from_str(&format!("Bearer {token}")) else {
        return false;
    };
    req.headers_mut().insert("authorization", auth);
    let Ok((mut ws, _)) = connect_async(req).await else {
        return false;
    };
    let mut heartbeat = tokio::time::interval_at(Instant::now() + HEARTBEAT, HEARTBEAT);
    let reopen_at = refresh_deadline(lifetime(&token));
    loop {
        tokio::select! {
            msg = ws.next() => match msg {
                Some(Ok(Message::Text(t))) if t.as_str() == "pull" => {
                    // Full means a ping is already waiting: same effect.
                    let _ = tx.try_send(());
                }
                // Includes 4001 (token expired): reconnect with a fresh token.
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return true,
                // "pong", and protocol pings (answered by tungstenite itself).
                Some(Ok(_)) => {}
            },
            _ = heartbeat.tick() => {
                if ws.send(Message::text("ping")).await.is_err() {
                    return true;
                }
            }
            _ = tokio::time::sleep_until(reopen_at) => {
                let _ = ws.close(None).await;
                return true;
            }
            _ = tx.closed() => return true,
        }
    }
}

/// `wss://<host>/v1/live` (`ws://` for an `http://` URL, as in local tests).
fn socket_url(cfg: &SyncConfig) -> String {
    ws_url(cfg, "/v1/live")
}

/// `wss://<host><path>` (`ws://` for an `http://` URL); also used by phone control.
pub(crate) fn ws_url(cfg: &SyncConfig, path: &str) -> String {
    let base = cfg.base();
    let base = match base.strip_prefix("http://") {
        Some(rest) => format!("ws://{rest}"),
        None => format!("wss://{}", base.strip_prefix("https://").unwrap_or(base)),
    };
    format!("{base}{path}")
}

/// When to reopen with a fresh token: a minute before the token's lifetime
/// runs out, counted from now, at least 5 s; 4 minutes if the lifetime is
/// unknown. The lifetime (`exp - iat`) is used instead of `exp` against the
/// local clock, so a client clock ahead of the server's does not make every
/// session end after 5 s.
pub(crate) fn refresh_deadline(lifetime: Option<i64>) -> Instant {
    let secs = lifetime.map_or(240, |l| (l - REFRESH_EARLY_SECS).max(5));
    Instant::now() + Duration::from_secs(secs as u64)
}

/// `exp - iat` of a JWT, in seconds. Decoded, not verified: it is our own
/// access token, and the server verifies it.
pub(crate) fn lifetime(token: &str) -> Option<i64> {
    let payload = token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    Some(v["exp"].as_i64()? - v["iat"].as_i64()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::SyncError;
    use async_trait::async_trait;
    use serde_json::json;
    use std::sync::Mutex;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
    use tokio_tungstenite::tungstenite::protocol::CloseFrame;
    use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

    /// A token with `exp`, shaped like a JWT (the payload is all we read).
    fn token(n: u32) -> String {
        let payload = URL_SAFE_NO_PAD
            .encode(json!({ "sub": "u", "n": n, "exp": 4_000_000_000i64 }).to_string());
        format!("eyJhbGciOiJFZERTQSJ9.{payload}.sig")
    }

    /// Hands out token(1), token(2), … one per call.
    struct Counting(Mutex<u32>);

    #[async_trait]
    impl TokenSource for Counting {
        async fn token(&self) -> Result<String, SyncError> {
            let mut n = self.0.lock().unwrap();
            *n += 1;
            Ok(token(*n))
        }
    }

    #[test]
    fn deadline_uses_the_token_lifetime_not_the_local_clock() {
        // Our clock an hour ahead of the server's: `exp` is already in our past.
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        let payload =
            URL_SAFE_NO_PAD.encode(json!({ "iat": now - 4500, "exp": now - 3600 }).to_string());
        let left = refresh_deadline(lifetime(&format!("h.{payload}.s"))) - Instant::now();
        assert!(
            left > Duration::from_secs(800) && left <= Duration::from_secs(840),
            "{left:?}"
        );
    }

    #[test]
    fn lifetime_needs_exp_and_iat() {
        assert_eq!(lifetime(&token(1)), None);
        assert_eq!(lifetime("not-a-jwt"), None);
    }

    #[test]
    fn url_is_wss_v1_live() {
        let mut cfg = SyncConfig {
            sync_url: "https://s.example.dev/".into(),
            client_id: "c".into(),
        };
        assert_eq!(socket_url(&cfg), "wss://s.example.dev/v1/live");
        cfg.sync_url = "http://127.0.0.1:9".into();
        assert_eq!(socket_url(&cfg), "ws://127.0.0.1:9/v1/live");
    }

    /// Accepts one socket on `listener` and returns it with its bearer token.
    async fn accept(
        listener: &tokio::net::TcpListener,
    ) -> (
        tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
        String,
    ) {
        let (stream, _) = listener.accept().await.unwrap();
        let seen = Arc::new(Mutex::new(String::new()));
        let s2 = seen.clone();
        let ws =
            tokio_tungstenite::accept_hdr_async(stream, move |req: &Request, resp: Response| {
                *s2.lock().unwrap() = req
                    .headers()
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string();
                Ok(resp)
            })
            .await
            .unwrap();
        let auth = seen.lock().unwrap().clone();
        (ws, auth)
    }

    /// Against a local server: the handshake carries the bearer token and a
    /// "pull" message comes out as a ping.
    #[tokio::test]
    async fn local_server_pull_reaches_the_channel() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut ws, auth) = accept(&listener).await;
            ws.send(Message::text("pull")).await.unwrap();
            let _ = ws.next().await;
            auth
        });
        let cfg = SyncConfig {
            sync_url: format!("http://127.0.0.1:{port}"),
            client_id: "c".into(),
        };
        let mut rx = realtime(&cfg, Arc::new(Counting(Mutex::new(0))));
        let ping = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await;
        assert_eq!(ping.unwrap(), Some(()));
        drop(rx);
        let auth = tokio::time::timeout(Duration::from_secs(10), server)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(auth, format!("Bearer {}", token(1)));
    }

    /// The server closes with 4001 (token expired): the client reconnects
    /// with a fresh token and keeps delivering pings.
    #[tokio::test]
    async fn close_4001_reconnects_with_new_token() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut first, a1) = accept(&listener).await;
            first
                .close(Some(CloseFrame {
                    code: CloseCode::from(4001),
                    reason: "token expired".into(),
                }))
                .await
                .unwrap();
            let (mut second, a2) = accept(&listener).await;
            second.send(Message::text("pull")).await.unwrap();
            let _ = second.next().await;
            (a1, a2)
        });
        let cfg = SyncConfig {
            sync_url: format!("http://127.0.0.1:{port}"),
            client_id: "c".into(),
        };
        let mut rx = realtime(&cfg, Arc::new(Counting(Mutex::new(0))));
        let ping = tokio::time::timeout(Duration::from_secs(15), rx.recv()).await;
        assert_eq!(ping.unwrap(), Some(()));
        drop(rx);
        let (a1, a2) = tokio::time::timeout(Duration::from_secs(10), server)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(a1, format!("Bearer {}", token(1)));
        assert_eq!(a2, format!("Bearer {}", token(2)));
    }
}
