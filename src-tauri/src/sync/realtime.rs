//! The Supabase Realtime "pull now" signal.
//!
//! The server sends a private Broadcast message, event `pull`, on topic
//! `sync:<user id>` whenever a push changes something (see
//! `supabase/migrations/0002_sync.sql`). This module keeps a WebSocket joined
//! to that topic (Phoenix protocol, `vsn=1.0.0` JSON frames), sends the
//! heartbeat, hands Realtime a fresh access token before the old one expires,
//! reconnects with exponential backoff, and yields `()` for each `pull`. It
//! carries no data: the engine pulls. TLS is rustls with the webpki roots,
//! so no OpenSSL or OS certificate store is needed on any platform.

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

use super::transport::{SyncConfig, TokenSource};

/// Phoenix heartbeat interval (the server drops a socket silent for 60 s).
const HEARTBEAT: Duration = Duration::from_secs(25);
/// First reconnect delay.
const MIN_BACKOFF: Duration = Duration::from_secs(1);
/// Longest reconnect delay.
const MAX_BACKOFF: Duration = Duration::from_secs(60);
/// How long before the token's expiry a fresh one is sent.
const REFRESH_EARLY_SECS: i64 = 60;
/// The `ref` of the join message, to recognise its reply.
const JOIN_REF: &str = "1";

/// Starts the Realtime task and returns its ping channel. The task stops when
/// the receiver is dropped. Bursts collapse: at most one ping waits.
pub fn realtime(cfg: &SyncConfig, tokens: Arc<dyn TokenSource>) -> mpsc::Receiver<()> {
    let (tx, rx) = mpsc::channel(1);
    let url = socket_url(cfg);
    tokio::spawn(async move {
        let mut backoff = MIN_BACKOFF;
        while !tx.is_closed() {
            if session(&url, tokens.as_ref(), &tx).await {
                // A session that got joined resets the backoff.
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

/// One connection, until it drops. Returns whether the join succeeded.
/// Errors are not logged: they could echo the token.
async fn session(url: &str, tokens: &dyn TokenSource, tx: &mpsc::Sender<()>) -> bool {
    let Ok(token) = tokens.token().await else {
        return false;
    };
    let Some((user, exp)) = claims(&token) else {
        return false;
    };
    let topic = format!("realtime:sync:{user}");
    let Ok((mut ws, _)) = connect_async(url).await else {
        return false;
    };
    if ws
        .send(Message::text(join_message(&topic, &token)))
        .await
        .is_err()
    {
        return false;
    }
    let mut joined = false;
    let mut next_ref: u64 = 1;
    let mut heartbeat = tokio::time::interval_at(Instant::now() + HEARTBEAT, HEARTBEAT);
    let mut refresh_at = refresh_deadline(exp);
    loop {
        let outgoing = tokio::select! {
            msg = ws.next() => match msg {
                Some(Ok(Message::Text(t))) => match parse(t.as_str(), &topic) {
                    Incoming::Pull => {
                        // Full means a ping is already waiting: same effect.
                        let _ = tx.try_send(());
                        None
                    }
                    Incoming::Joined => {
                        joined = true;
                        None
                    }
                    Incoming::Failed => return joined,
                    Incoming::Other => None,
                },
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return joined,
                // Pings are answered by tungstenite itself.
                Some(Ok(_)) => None,
            },
            _ = heartbeat.tick() => {
                next_ref += 1;
                Some(heartbeat_message(next_ref))
            }
            _ = tokio::time::sleep_until(refresh_at) => {
                let Ok(fresh) = tokens.token().await else { return joined };
                refresh_at = refresh_deadline(claims(&fresh).and_then(|(_, e)| e));
                next_ref += 1;
                Some(access_token_message(&topic, &fresh, next_ref))
            }
            _ = tx.closed() => return joined,
        };
        if let Some(text) = outgoing
            && ws.send(Message::text(text)).await.is_err()
        {
            return joined;
        }
    }
}

/// `wss://<host>/realtime/v1/websocket?apikey=<anon>&vsn=1.0.0` (`ws://` for
/// an `http://` project URL, as in local tests).
fn socket_url(cfg: &SyncConfig) -> String {
    let base = cfg.supabase_url.trim_end_matches('/');
    let base = match base.strip_prefix("http://") {
        Some(rest) => format!("ws://{rest}"),
        None => format!("wss://{}", base.strip_prefix("https://").unwrap_or(base)),
    };
    format!(
        "{base}/realtime/v1/websocket?apikey={}&vsn=1.0.0",
        cfg.supabase_anon_key
    )
}

/// When to send a fresh token: a minute before `exp` (Unix seconds), at least
/// 5 s from now; 4 minutes from now if the token has no expiry.
fn refresh_deadline(exp: Option<i64>) -> Instant {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    let secs = exp.map_or(240, |e| (e - REFRESH_EARLY_SECS - now).max(5));
    Instant::now() + Duration::from_secs(secs as u64)
}

/// The `sub` (user id) and `exp` claims of a JWT. The payload is decoded but
/// not verified: it is our own session token, and the server verifies it.
fn claims(token: &str) -> Option<(String, Option<i64>)> {
    let payload = token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    Some((v["sub"].as_str()?.to_string(), v["exp"].as_i64()))
}

/// Joins `topic` as a private Broadcast channel, not echoing our own sends.
fn join_message(topic: &str, token: &str) -> String {
    json!({
        "topic": topic,
        "event": "phx_join",
        "payload": {
            "config": { "broadcast": { "self": false }, "private": true },
            "access_token": token,
        },
        "ref": JOIN_REF,
        "join_ref": JOIN_REF,
    })
    .to_string()
}

/// The socket-level heartbeat.
fn heartbeat_message(r: u64) -> String {
    json!({ "topic": "phoenix", "event": "heartbeat", "payload": {}, "ref": r.to_string() })
        .to_string()
}

/// Hands Realtime a fresh token for `topic` before the old one expires.
fn access_token_message(topic: &str, token: &str, r: u64) -> String {
    json!({
        "topic": topic,
        "event": "access_token",
        "payload": { "access_token": token },
        "ref": r.to_string(),
        "join_ref": JOIN_REF,
    })
    .to_string()
}

/// What an incoming frame means to us.
#[derive(Debug, PartialEq, Eq)]
enum Incoming {
    /// A `pull` broadcast on our topic.
    Pull,
    /// The join was accepted.
    Joined,
    /// The join was refused, or the channel errored or closed: reconnect.
    Failed,
    /// Anything else (heartbeat replies, presence, system notices).
    Other,
}

/// Classifies one text frame.
fn parse(text: &str, topic: &str) -> Incoming {
    let Ok(v) = serde_json::from_str::<Value>(text) else {
        return Incoming::Other;
    };
    if v["topic"] != topic {
        return Incoming::Other;
    }
    match v["event"].as_str() {
        Some("broadcast") if v["payload"]["event"] == "pull" => Incoming::Pull,
        Some("phx_reply") if v["ref"] == JOIN_REF => {
            if v["payload"]["status"] == "ok" {
                Incoming::Joined
            } else {
                Incoming::Failed
            }
        }
        Some("phx_error" | "phx_close") => Incoming::Failed,
        _ => Incoming::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::SyncError;
    use async_trait::async_trait;

    /// A token with `sub` and a far `exp`, shaped like a JWT.
    fn token(sub: &str) -> String {
        let payload =
            URL_SAFE_NO_PAD.encode(json!({ "sub": sub, "exp": 4_000_000_000i64 }).to_string());
        format!("eyJhbGciOiJSUzI1NiJ9.{payload}.sig")
    }

    /// Always hands out the same token.
    struct Fixed(String);

    #[async_trait]
    impl TokenSource for Fixed {
        async fn token(&self) -> Result<String, SyncError> {
            Ok(self.0.clone())
        }
    }

    #[test]
    fn claims_read_sub_and_exp() {
        assert_eq!(
            claims(&token("user_1")),
            Some(("user_1".into(), Some(4_000_000_000)))
        );
        assert_eq!(claims("not-a-jwt"), None);
    }

    #[test]
    fn url_uses_wss_and_the_anon_key() {
        let mut cfg = SyncConfig {
            supabase_url: "https://p.supabase.co/".into(),
            supabase_anon_key: "anon".into(),
            ..SyncConfig::default()
        };
        assert_eq!(
            socket_url(&cfg),
            "wss://p.supabase.co/realtime/v1/websocket?apikey=anon&vsn=1.0.0"
        );
        cfg.supabase_url = "http://127.0.0.1:9".into();
        assert!(socket_url(&cfg).starts_with("ws://127.0.0.1:9/realtime/v1/websocket?"));
    }

    #[test]
    fn frames_are_phoenix_shaped() {
        let join: Value = serde_json::from_str(&join_message("realtime:sync:u", "t")).unwrap();
        assert_eq!(join["event"], "phx_join");
        assert_eq!(join["payload"]["config"]["private"], true);
        assert_eq!(join["payload"]["config"]["broadcast"]["self"], false);
        assert_eq!(join["payload"]["access_token"], "t");
        let hb: Value = serde_json::from_str(&heartbeat_message(7)).unwrap();
        assert_eq!(
            (hb["topic"].as_str(), hb["event"].as_str()),
            (Some("phoenix"), Some("heartbeat"))
        );
        let at: Value =
            serde_json::from_str(&access_token_message("realtime:sync:u", "t2", 8)).unwrap();
        assert_eq!(at["event"], "access_token");
        assert_eq!(at["payload"]["access_token"], "t2");
    }

    #[test]
    fn parse_classifies_frames() {
        let t = "realtime:sync:u";
        let pull = r#"{"topic":"realtime:sync:u","event":"broadcast","payload":{"type":"broadcast","event":"pull","payload":{}},"ref":null}"#;
        assert_eq!(parse(pull, t), Incoming::Pull);
        assert_eq!(parse(pull, "realtime:sync:other"), Incoming::Other);
        let ok = r#"{"topic":"realtime:sync:u","event":"phx_reply","payload":{"status":"ok","response":{}},"ref":"1"}"#;
        assert_eq!(parse(ok, t), Incoming::Joined);
        let refused = r#"{"topic":"realtime:sync:u","event":"phx_reply","payload":{"status":"error","response":{"reason":"unauthorized"}},"ref":"1"}"#;
        assert_eq!(parse(refused, t), Incoming::Failed);
        let closed = r#"{"topic":"realtime:sync:u","event":"phx_close","payload":{},"ref":"1"}"#;
        assert_eq!(parse(closed, t), Incoming::Failed);
        let hb = r#"{"topic":"phoenix","event":"phx_reply","payload":{"status":"ok"},"ref":"2"}"#;
        assert_eq!(parse(hb, t), Incoming::Other);
        assert_eq!(parse("garbage", t), Incoming::Other);
    }

    /// Against a local WebSocket server: the client joins its own topic with
    /// the token, and a `pull` broadcast comes out as a ping.
    #[tokio::test]
    async fn local_server_ping_reaches_the_channel() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let tok = token("user_1");
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            let Some(Ok(Message::Text(join))) = ws.next().await else {
                panic!("no join frame");
            };
            let join: Value = serde_json::from_str(join.as_str()).unwrap();
            let topic = "realtime:sync:user_1";
            for (event, payload) in [
                ("phx_reply", json!({ "status": "ok", "response": {} })),
                (
                    "broadcast",
                    json!({ "type": "broadcast", "event": "pull", "payload": {} }),
                ),
            ] {
                let frame =
                    json!({ "topic": topic, "event": event, "payload": payload, "ref": "1" });
                ws.send(Message::text(frame.to_string())).await.unwrap();
            }
            // Keep the socket open until the client is done.
            let _ = ws.next().await;
            join
        });
        let cfg = SyncConfig {
            supabase_url: format!("http://127.0.0.1:{port}"),
            supabase_anon_key: "anon".into(),
            ..SyncConfig::default()
        };
        let mut rx = realtime(&cfg, Arc::new(Fixed(tok.clone())));
        let ping = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await;
        assert_eq!(ping.unwrap(), Some(()));
        drop(rx);
        let join = tokio::time::timeout(Duration::from_secs(10), server)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(join["topic"], "realtime:sync:user_1");
        assert_eq!(join["event"], "phx_join");
        assert_eq!(join["payload"]["access_token"], tok.as_str());
    }
}
