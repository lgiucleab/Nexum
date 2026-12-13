//! Live spike (ignored): does a real sign-in against the sync Worker give a
//! token that `/v1` accepts?
//!
//! Needs the owner at the keyboard and `NEXUM_SYNC_TEST_URL` (the Worker,
//! e.g. `http://127.0.0.1:8787` under `wrangler dev`); skips if it is missing.
//! `NEXUM_SYNC_TEST_CLIENT_ID` overrides the client id (default `nexum-desktop`).
//! Run: `cargo test --test spike_sync_auth -- --ignored --nocapture`
//! It goes through the app's own code (`sign_in_url`, `listen_once`,
//! `AppAuth`) and its only server call is the read-only `state`.

use std::sync::Arc;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use nexum_lib::storage::Db;
use nexum_lib::sync::SyncError;
use nexum_lib::sync::auth::{
    AppAuth, REDIRECT_PORTS, ResultTexts, listen_once, pkce, random_state, sign_in_url,
};
use nexum_lib::sync::transport::{CloudflareTransport, SyncConfig, SyncTransport, TokenSource};

/// Reads a variable; `None` when unset or empty.
fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

/// Prints a token's shape without the token: its claim names and the
/// non-identifying `iss`, `aud` and `azp` values (never `sub`).
fn describe(token: &str) {
    let Some(payload) = token.split('.').nth(1) else {
        println!("opaque token ({} chars), not a JWT", token.len());
        return;
    };
    let claims: serde_json::Value = URL_SAFE_NO_PAD
        .decode(payload)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let names: Vec<&String> = claims
        .as_object()
        .map(|o| o.keys().collect())
        .unwrap_or_default();
    println!(
        "JWT, claims {names:?}; iss={} aud={} azp={}",
        claims["iss"], claims["aud"], claims["azp"]
    );
}

/// Lends the signed-in `AppAuth` to the transport.
struct Shared(Arc<AppAuth>);

#[async_trait::async_trait]
impl TokenSource for Shared {
    /// The account's current access token.
    async fn token(&self) -> Result<String, SyncError> {
        self.0.token().await
    }
}

/// Full interactive flow: PKCE sign-in in the system browser, code exchange,
/// then one `state` call to the Worker with the access token.
#[tokio::test]
#[ignore = "live: needs a running sync Worker and a browser"]
async fn spike_sync_auth() {
    let Some(url) = var("NEXUM_SYNC_TEST_URL") else {
        println!("SKIP: set NEXUM_SYNC_TEST_URL (see file header)");
        return;
    };
    let cfg = SyncConfig {
        sync_url: url.trim_end_matches('/').into(),
        client_id: var("NEXUM_SYNC_TEST_CLIENT_ID").unwrap_or_else(|| "nexum-desktop".into()),
    };
    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(Db::open(&dir.path().join("n.db"), &[7; 32]).unwrap());
    let auth = Arc::new(AppAuth::new(cfg.clone(), db).unwrap());

    let (addr, rx) = listen_once(
        REDIRECT_PORTS,
        ResultTexts {
            approved: "You're signed in to Nexum".into(),
            close: "You can close this tab.".into(),
            refused: "Sign-in didn't go through".into(),
            retry: "Try again.".into(),
        },
    )
    .await
    .unwrap();
    let (verifier, challenge) = pkce();
    let state = random_state();
    println!(
        "\nOpen this URL in your browser and sign in:\n\n{}\n",
        sign_in_url(&cfg, &challenge, &state, addr.port(), None)
    );
    let (cb, answer) = rx.await.expect("callback");
    let code = cb.code_for(&state).unwrap();
    auth.exchange(&code, &verifier, addr.port(), |_| Ok(()))
        .await
        .unwrap();
    let _ = answer.send(true);
    println!("signed in: {}", auth.status().await.unwrap().signed_in);

    describe(&auth.token().await.unwrap());
    let transport = CloudflareTransport::new(&cfg, Box::new(Shared(auth))).unwrap();
    match transport.state().await {
        Ok(s) => println!("/v1/state accepted the token (generation {})", s.generation),
        Err(e) => println!("/v1/state refused: {e}"),
    }
}
