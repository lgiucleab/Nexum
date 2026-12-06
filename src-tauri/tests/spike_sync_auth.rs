//! Live spike (ignored): does a Clerk token pass Supabase RLS?
//!
//! Needs the owner at the keyboard and these variables (skips if any is missing):
//! `NEXUM_SYNC_TEST_CLERK_FRONTEND_API` (host, e.g. `foo.clerk.accounts.dev`),
//! `NEXUM_SYNC_TEST_CLERK_CLIENT_ID` (OAuth app, public client with PKCE),
//! `NEXUM_SYNC_TEST_SUPABASE_URL`, `NEXUM_SYNC_TEST_SUPABASE_ANON_KEY`.
//! Optional, for token kind (b): `NEXUM_SYNC_TEST_CLERK_SESSION_ID` and
//! `NEXUM_SYNC_TEST_CLERK_CLIENT_JWT` (a Native API client token).
//! Run: `cargo test --test spike_sync_auth -- --ignored --nocapture`
//! It uses the sync schema from `supabase/migrations/0002_sync.sql` and never
//! changes synced data: its only write is an empty `sync_push`.

use aws_lc_rs::digest;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::Url;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// Reads a required variable; `None` means the spike should skip.
fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

/// `n` random bytes as base64url, for the PKCE verifier and the state.
fn random_b64(n: usize) -> String {
    let mut b = vec![0u8; n];
    getrandom::fill(&mut b).expect("os randomness");
    URL_SAFE_NO_PAD.encode(b)
}

/// Selects the caller's `users_state` rows (RLS) with a bearer token and prints status and body.
/// Returns the HTTP status.
async fn supabase_select(http: &reqwest::Client, kind: &str, token: &str) -> u16 {
    let base = var("NEXUM_SYNC_TEST_SUPABASE_URL").unwrap();
    let anon = var("NEXUM_SYNC_TEST_SUPABASE_ANON_KEY").unwrap();
    let url = format!(
        "{}/rest/v1/users_state?select=*",
        base.trim_end_matches('/')
    );
    let res = http
        .get(url)
        .header("apikey", &anon)
        .bearer_auth(token)
        .send()
        .await
        .expect("supabase reachable");
    let status = res.status().as_u16();
    println!(
        "[{kind}] select -> HTTP {status}: {}",
        res.text().await.unwrap_or_default()
    );
    status
}

/// Pushes an empty batch as the token's owner, then selects. The push writes
/// no record: for a new user it creates the `users_state` row from the `sub`
/// claim (generation 0, as a fresh device assumes); for a user who has wiped
/// before it answers 410 (generation mismatch) and writes nothing. Either
/// status, unlike 401, shows the token was accepted; a following select that
/// returns only the caller's row shows RLS accepted the `sub` claim.
async fn try_token(http: &reqwest::Client, kind: &str, token: &str) {
    let base = var("NEXUM_SYNC_TEST_SUPABASE_URL").unwrap();
    let anon = var("NEXUM_SYNC_TEST_SUPABASE_ANON_KEY").unwrap();
    let res = http
        .post(format!(
            "{}/rest/v1/rpc/sync_push",
            base.trim_end_matches('/')
        ))
        .header("apikey", &anon)
        .header("content-type", "application/json")
        .bearer_auth(token)
        .body(r#"{"generation":0,"records":[]}"#)
        .send()
        .await
        .expect("supabase reachable");
    println!("[{kind}] empty sync_push -> HTTP {}", res.status());
    supabase_select(http, kind, token).await;
}

/// Full interactive flow: PKCE sign-in in the system browser, code exchange,
/// then both token kinds against Supabase.
#[tokio::test]
#[ignore = "live: needs the owner's Clerk and Supabase projects and a browser"]
async fn spike_sync_auth() {
    let (Some(fapi), Some(client_id), Some(_), Some(_)) = (
        var("NEXUM_SYNC_TEST_CLERK_FRONTEND_API"),
        var("NEXUM_SYNC_TEST_CLERK_CLIENT_ID"),
        var("NEXUM_SYNC_TEST_SUPABASE_URL"),
        var("NEXUM_SYNC_TEST_SUPABASE_ANON_KEY"),
    ) else {
        println!("SKIP: set the four NEXUM_SYNC_TEST_* variables (see file header)");
        return;
    };
    let http = reqwest::Client::new();

    // Loopback listener on a random port; the redirect lands here.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let redirect = format!(
        "http://127.0.0.1:{}/callback",
        listener.local_addr().unwrap().port()
    );

    let verifier = random_b64(48);
    let challenge = URL_SAFE_NO_PAD.encode(digest::digest(&digest::SHA256, verifier.as_bytes()));
    let state = random_b64(16);

    let mut auth = Url::parse(&format!("https://{fapi}/oauth/authorize")).unwrap();
    auth.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &client_id)
        .append_pair("redirect_uri", &redirect)
        .append_pair("scope", "openid profile email")
        .append_pair("state", &state)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256");
    println!("\nOpen this URL in your browser and sign in:\n\n{auth}\n");

    // Wait for the redirect and read `code` and `state` from the request line.
    let (mut sock, _) = listener.accept().await.unwrap();
    let mut buf = vec![0u8; 8192];
    let n = sock.read(&mut buf).await.unwrap();
    let req = String::from_utf8_lossy(&buf[..n]).to_string();
    let target = req.split_whitespace().nth(1).expect("request line");
    let cb = Url::parse(&format!("http://127.0.0.1{target}")).unwrap();
    let q = |k: &str| {
        cb.query_pairs()
            .find(|(n, _)| n == k)
            .map(|(_, v)| v.to_string())
    };
    let _ = sock
        .write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\nYou can close this tab.")
        .await;
    assert_eq!(
        q("state").as_deref(),
        Some(state.as_str()),
        "state mismatch"
    );
    let code = q("code").expect("no code in callback");

    // Exchange the code (form body built by hand; reqwest has no `form` feature here).
    let mut body = Url::parse("http://x/").unwrap();
    body.query_pairs_mut()
        .append_pair("grant_type", "authorization_code")
        .append_pair("code", &code)
        .append_pair("redirect_uri", &redirect)
        .append_pair("client_id", &client_id)
        .append_pair("code_verifier", &verifier);
    let res = http
        .post(format!("https://{fapi}/oauth/token"))
        .header("content-type", "application/x-www-form-urlencoded")
        .body(body.query().unwrap().to_string())
        .send()
        .await
        .unwrap();
    let tok: serde_json::Value =
        serde_json::from_str(&res.text().await.unwrap()).expect("token json");
    println!(
        "token response keys: {:?}",
        tok.as_object().map(|o| o.keys().collect::<Vec<_>>())
    );

    // (a) the OAuth access token; (b) a session token from the Native API.
    if let Some(a) = tok["access_token"].as_str() {
        try_token(&http, "a-oauth-access-token", a).await;
    }
    if let (Some(sid), Some(cj)) = (
        var("NEXUM_SYNC_TEST_CLERK_SESSION_ID"),
        var("NEXUM_SYNC_TEST_CLERK_CLIENT_JWT"),
    ) {
        let res = http
            .post(format!(
                "https://{fapi}/v1/client/sessions/{sid}/tokens?_is_native=1"
            ))
            .header("authorization", cj)
            .send()
            .await
            .unwrap();
        let v: serde_json::Value =
            serde_json::from_str(&res.text().await.unwrap()).unwrap_or_default();
        match v["jwt"].as_str() {
            Some(j) => try_token(&http, "b-session-token", j).await,
            None => println!("[b-session-token] no jwt in response: {v}"),
        }
    } else {
        println!("[b-session-token] skipped: session id / client jwt not provided");
    }
}
