//! The sync server interface and its Supabase implementation.
//!
//! `SyncTransport` mirrors the Postgres functions in
//! `supabase/migrations/0002_sync.sql` one to one. The server is dumb storage:
//! it enforces only ordering rules (epochs, last-writer-wins, final deletion,
//! compare-and-swap on the trust list, pairing states). Everything that
//! matters for trust (signatures, the pairing code, decryption) is checked by
//! the clients, so a hostile server can withhold data but can't add a key or
//! a device. `SupabaseTransport` calls the functions over PostgREST
//! (`/rest/v1/rpc/<fn>`) with the user's Clerk session token; the in-memory
//! `fake_server::FakeServer` implements the same rules for tests.

use std::time::Duration;

use async_trait::async_trait;
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use super::SyncError;
use super::crypto::{DevicePublic, PairingNonce, SignPublic};
use super::keys::{Handout, TrustList};
use super::records::RemoteRecord;

/// Most records one `push` may carry (the server refuses more).
pub const PUSH_MAX: usize = 200;
/// Most records one `pull` page returns (the server caps the limit).
pub const PULL_MAX: u32 = 500;

/// How long one server call may take.
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);

/// The public identifiers of the owner's Clerk and Supabase projects. They are
/// public by design (shipped in every client); nothing here is a secret.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SyncConfig {
    /// Clerk frontend API domain.
    pub clerk_frontend_api: String,
    /// Clerk OAuth client id.
    pub clerk_client_id: String,
    /// Supabase project URL.
    pub supabase_url: String,
    /// Supabase anon (publishable) key.
    pub supabase_anon_key: String,
}

impl SyncConfig {
    /// The config built into this binary from `src-tauri/sync.toml`.
    pub fn embedded() -> Result<Self, SyncError> {
        Self::parse(include_str!("../../sync.toml"))
    }

    /// Parses `key = "value"` lines; any empty value means sync isn't set up.
    // shortcut: flat `key = "value"` lines only (no tables, escapes or inline
    // comments); switch to a TOML parser if the file ever needs more.
    pub fn parse(text: &str) -> Result<Self, SyncError> {
        let mut c = Self::default();
        for line in text.lines().map(str::trim) {
            let Some((k, v)) = line.split_once('=') else {
                continue;
            };
            let v = v.trim().trim_matches('"').to_string();
            match k.trim() {
                "clerk_frontend_api" => c.clerk_frontend_api = v,
                "clerk_client_id" => c.clerk_client_id = v,
                "supabase_url" => c.supabase_url = v,
                "supabase_anon_key" => c.supabase_anon_key = v,
                _ => {}
            }
        }
        let all = [
            &c.clerk_frontend_api,
            &c.clerk_client_id,
            &c.supabase_url,
            &c.supabase_anon_key,
        ];
        if all.iter().any(|v| v.is_empty()) {
            return Err(SyncError::NotConfigured);
        }
        Ok(c)
    }
}

/// Supplies a fresh session token for each server call (Clerk, in the app).
#[async_trait]
pub trait TokenSource: Send + Sync {
    /// A currently valid bearer token for the signed-in user.
    async fn token(&self) -> Result<String, SyncError>;
}

#[async_trait]
impl<T: TokenSource + ?Sized> TokenSource for std::sync::Arc<T> {
    /// Delegates to the shared source (the app's one `ClerkAuth`).
    async fn token(&self) -> Result<String, SyncError> {
        (**self).token().await
    }
}

/// What `push` reports.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PushResult {
    /// Server time in milliseconds since the Unix epoch (for clock skew).
    pub now: i64,
    /// Ids written, or already stored with the same `updated_at`. A sent id
    /// missing here was refused: another epoch, deleted id, or an older write.
    pub accepted: Vec<Uuid>,
}

/// One page of `pull`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PullPage {
    /// The user's wipe generation; a change means "synced data was deleted".
    pub generation: i64,
    /// Records in change-number order.
    pub records: Vec<RemoteRecord>,
    /// Change number to pass as `after` next time (unchanged if empty).
    pub cursor: i64,
}

/// The user's server-side counters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncState {
    /// Bumped by every `wipe`.
    pub generation: i64,
    /// The newest epoch (0 before first setup). Kept across a wipe, so a stale
    /// device's old-epoch writes stay refused after "Start again".
    pub current_epoch: u32,
}

/// Where a pairing request stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RequestState {
    /// Posted by the new device.
    Pending,
    /// An existing device posted its signing key and nonce.
    Answered,
    /// The new device revealed its nonce; both can show the code.
    Revealed,
    /// Approved; the handouts are stored.
    Approved,
    /// Rejected by the user.
    Rejected,
}

/// A pairing request as the server stores it. Nothing in it is trusted: the
/// devices check the commitment and compare the code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceRequest {
    /// Request id (server-assigned).
    pub id: Uuid,
    /// The new device's public identity.
    pub device: DevicePublic,
    /// `crypto::commitment` of the new device.
    #[serde(with = "b64")]
    pub commitment: [u8; 32],
    /// The answering device's signing key.
    pub approver: Option<SignPublic>,
    /// The answering device's nonce.
    pub approver_nonce: Option<PairingNonce>,
    /// The new device's nonce, once revealed.
    pub revealed_nonce: Option<PairingNonce>,
    /// Current state.
    pub state: RequestState,
    /// Creation time, milliseconds since the Unix epoch.
    pub created_at: i64,
}

/// The sync server. Every method is one server function.
#[async_trait]
pub trait SyncTransport: Send + Sync {
    /// Upserts up to `PUSH_MAX` records under the server's rules. `generation`
    /// is the wipe generation this device knows; any other is `Wiped` and
    /// writes nothing.
    async fn push(
        &self,
        generation: i64,
        records: &[RemoteRecord],
    ) -> Result<PushResult, SyncError>;
    /// Records whose change number is above `after`, at most `limit` (capped at `PULL_MAX`).
    async fn pull(&self, after: i64, limit: u32) -> Result<PullPage, SyncError>;
    /// Starts `epoch` (must be current + 1) and stores its handouts, the
    /// recovery one (device `Uuid::nil()`) included. `Conflict` otherwise.
    async fn rotate(
        &self,
        epoch: u32,
        handouts: &[Handout],
        recovery: &Handout,
    ) -> Result<(), SyncError>;
    /// The stored trust list, if any.
    async fn trust_get(&self) -> Result<Option<TrustList>, SyncError>;
    /// Stores `list` if the stored version is `expected_version` (0 when none)
    /// and `list` is longer; `Conflict` otherwise, so the caller re-appends.
    async fn trust_put(&self, expected_version: u64, list: &TrustList) -> Result<(), SyncError>;
    /// Posts a pairing request; returns its id.
    async fn request_device(
        &self,
        device: &DevicePublic,
        commitment: &[u8; 32],
    ) -> Result<Uuid, SyncError>;
    /// An existing device answers a pending request.
    async fn answer_device(
        &self,
        request: Uuid,
        approver: &SignPublic,
        nonce: &PairingNonce,
    ) -> Result<(), SyncError>;
    /// The new device reveals its nonce on an answered request.
    async fn reveal_device(&self, request: Uuid, nonce: &PairingNonce) -> Result<(), SyncError>;
    /// Approves a revealed request and stores the new device's handouts.
    /// Approving an approved request is a no-op.
    async fn approve_device(&self, request: Uuid, handouts: &[Handout]) -> Result<(), SyncError>;
    /// Rejects a request that isn't approved.
    async fn reject_device(&self, request: Uuid) -> Result<(), SyncError>;
    /// Drops a device's requests and handouts (the trust list says the rest).
    async fn remove_device(&self, device: Uuid) -> Result<(), SyncError>;
    /// Every pairing request of the user, oldest first; callers filter by state.
    async fn devices(&self) -> Result<Vec<DeviceRequest>, SyncError>;
    /// Handouts stored for `device` (`Uuid::nil()` for recovery), by epoch.
    async fn handouts(&self, device: Uuid) -> Result<Vec<Handout>, SyncError>;
    /// The stored recovery publics (id `Uuid::nil()`), if any.
    async fn recovery_get(&self) -> Result<Option<DevicePublic>, SyncError>;
    /// Stores the recovery publics (id must be `Uuid::nil()`).
    async fn recovery_put(&self, public: &DevicePublic) -> Result<(), SyncError>;
    /// The user's counters.
    async fn state(&self) -> Result<SyncState, SyncError>;
    /// Deletes every row of the user and bumps the generation.
    async fn wipe(&self) -> Result<(), SyncError>;
}

/// Serde for byte fields as standard base64 (Postgres `decode(.., 'base64')`).
mod b64 {
    use super::{B64, Engine};
    use serde::{Deserialize, Deserializer, Serializer, de};

    /// Serializes bytes as base64.
    pub fn serialize<S: Serializer, T: AsRef<[u8]>>(v: &T, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&B64.encode(v))
    }

    /// Deserializes base64 into bytes of the target's length.
    pub fn deserialize<'de, D: Deserializer<'de>, T: TryFrom<Vec<u8>>>(
        d: D,
    ) -> Result<T, D::Error> {
        let bytes = B64
            .decode(String::deserialize(d)?)
            .map_err(de::Error::custom)?;
        T::try_from(bytes).map_err(|_| de::Error::custom("wrong byte length"))
    }
}

/// A record on the wire: `RemoteRecord` with `sealed` as base64.
#[derive(Serialize, Deserialize)]
struct WireRecord {
    id: Uuid,
    epoch: u32,
    updated_at: i64,
    deleted: bool,
    #[serde(with = "b64")]
    sealed: Vec<u8>,
}

/// A pull page on the wire.
#[derive(Deserialize)]
struct WirePage {
    generation: i64,
    records: Vec<WireRecord>,
    cursor: i64,
}

/// Talks to the Supabase project through its Postgres functions.
pub struct SupabaseTransport {
    http: reqwest::Client,
    /// Project URL without a trailing slash.
    base: String,
    anon_key: String,
    token: Box<dyn TokenSource>,
}

impl SupabaseTransport {
    /// A transport for the project in `cfg`; `NotConfigured` if its URL or key is empty.
    pub fn new(cfg: &SyncConfig, token: Box<dyn TokenSource>) -> Result<Self, SyncError> {
        if cfg.supabase_url.is_empty() || cfg.supabase_anon_key.is_empty() {
            return Err(SyncError::NotConfigured);
        }
        let http = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .user_agent(concat!("Nexum/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| SyncError::Network(e.to_string()))?;
        Ok(Self {
            http,
            base: cfg.supabase_url.trim_end_matches('/').to_string(),
            anon_key: cfg.supabase_anon_key.clone(),
            token,
        })
    }

    /// Calls server function `f` with named `args` and parses its JSON result
    /// (an empty body, from a `void` function, reads as `null`). Errors map
    /// from the HTTP status, set by the functions' SQLSTATE `PT<status>`:
    /// 400 `Invalid`, 401/403 `Unauthorized`, 409 `Conflict`, 410 `Wiped`,
    /// anything else `Server`.
    async fn call<T: DeserializeOwned>(&self, f: &str, args: Value) -> Result<T, SyncError> {
        let token = self.token.token().await?;
        let resp = self
            .http
            .post(format!("{}/rest/v1/rpc/{f}", self.base))
            .header("apikey", &self.anon_key)
            .bearer_auth(token)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(args.to_string())
            .send()
            .await
            .map_err(|e| SyncError::Network(e.to_string()))?;
        let status = resp.status();
        let body = resp
            .bytes()
            .await
            .map_err(|e| SyncError::Network(e.to_string()))?;
        if !status.is_success() {
            // PostgREST errors are `{"code", "message", ...}`.
            let msg = serde_json::from_slice::<Value>(&body)
                .ok()
                .and_then(|v| v["message"].as_str().map(String::from))
                .unwrap_or_else(|| String::from_utf8_lossy(&body).into_owned());
            return Err(match status.as_u16() {
                400 => SyncError::Invalid(format!("{f}: {msg}")),
                401 | 403 => SyncError::Unauthorized,
                409 => SyncError::Conflict(msg),
                410 => SyncError::Wiped,
                _ => SyncError::Server(format!("{f}: {status}: {msg}")),
            });
        }
        let body: &[u8] = if body.is_empty() { b"null" } else { &body };
        serde_json::from_slice(body).map_err(|e| SyncError::Server(format!("{f}: bad reply: {e}")))
    }
}

#[async_trait]
impl SyncTransport for SupabaseTransport {
    /// `sync_push(generation, records)`.
    async fn push(
        &self,
        generation: i64,
        records: &[RemoteRecord],
    ) -> Result<PushResult, SyncError> {
        let wire: Vec<_> = records
            .iter()
            .map(|r| WireRecord {
                id: r.id,
                epoch: r.epoch,
                updated_at: r.updated_at,
                deleted: r.deleted,
                sealed: r.sealed.clone(),
            })
            .collect();
        self.call(
            "sync_push",
            json!({ "generation": generation, "records": wire }),
        )
        .await
    }

    /// `sync_pull(after, lim)`.
    async fn pull(&self, after: i64, limit: u32) -> Result<PullPage, SyncError> {
        let page: WirePage = self
            .call(
                "sync_pull",
                json!({ "after": after, "lim": limit.min(PULL_MAX) }),
            )
            .await?;
        Ok(PullPage {
            generation: page.generation,
            cursor: page.cursor,
            records: page
                .records
                .into_iter()
                .map(|w| RemoteRecord {
                    id: w.id,
                    epoch: w.epoch,
                    updated_at: w.updated_at,
                    deleted: w.deleted,
                    sealed: w.sealed,
                })
                .collect(),
        })
    }

    /// `sync_rotate(epoch, handouts, recovery)`.
    async fn rotate(
        &self,
        epoch: u32,
        handouts: &[Handout],
        recovery: &Handout,
    ) -> Result<(), SyncError> {
        let args = json!({ "epoch": epoch, "handouts": handouts, "recovery": recovery });
        self.call("sync_rotate", args).await
    }

    /// `sync_trust_get()`.
    async fn trust_get(&self) -> Result<Option<TrustList>, SyncError> {
        self.call("sync_trust_get", json!({})).await
    }

    /// `sync_trust_put(expected_version, list)`.
    async fn trust_put(&self, expected_version: u64, list: &TrustList) -> Result<(), SyncError> {
        let args = json!({ "expected_version": expected_version, "list": list });
        self.call("sync_trust_put", args).await
    }

    /// `sync_device_request(device, commitment)`.
    async fn request_device(
        &self,
        device: &DevicePublic,
        commitment: &[u8; 32],
    ) -> Result<Uuid, SyncError> {
        let args = json!({ "device": device, "commitment": B64.encode(commitment) });
        self.call("sync_device_request", args).await
    }

    /// `sync_device_answer(request, approver, nonce)`.
    async fn answer_device(
        &self,
        request: Uuid,
        approver: &SignPublic,
        nonce: &PairingNonce,
    ) -> Result<(), SyncError> {
        let args = json!({ "request": request, "approver": approver, "nonce": nonce });
        self.call("sync_device_answer", args).await
    }

    /// `sync_device_reveal(request, nonce)`.
    async fn reveal_device(&self, request: Uuid, nonce: &PairingNonce) -> Result<(), SyncError> {
        let args = json!({ "request": request, "nonce": nonce });
        self.call("sync_device_reveal", args).await
    }

    /// `sync_device_approve(request, handouts)`.
    async fn approve_device(&self, request: Uuid, handouts: &[Handout]) -> Result<(), SyncError> {
        let args = json!({ "request": request, "handouts": handouts });
        self.call("sync_device_approve", args).await
    }

    /// `sync_device_reject(request)`.
    async fn reject_device(&self, request: Uuid) -> Result<(), SyncError> {
        self.call("sync_device_reject", json!({ "request": request }))
            .await
    }

    /// `sync_device_remove(device)`.
    async fn remove_device(&self, device: Uuid) -> Result<(), SyncError> {
        self.call("sync_device_remove", json!({ "device": device }))
            .await
    }

    /// `sync_devices()`.
    async fn devices(&self) -> Result<Vec<DeviceRequest>, SyncError> {
        self.call("sync_devices", json!({})).await
    }

    /// `sync_handouts(device)`.
    async fn handouts(&self, device: Uuid) -> Result<Vec<Handout>, SyncError> {
        self.call("sync_handouts", json!({ "device": device }))
            .await
    }

    /// `sync_recovery_get()`.
    async fn recovery_get(&self) -> Result<Option<DevicePublic>, SyncError> {
        self.call("sync_recovery_get", json!({})).await
    }

    /// `sync_recovery_put(public_key)`.
    async fn recovery_put(&self, public: &DevicePublic) -> Result<(), SyncError> {
        self.call("sync_recovery_put", json!({ "public_key": public }))
            .await
    }

    /// `sync_state()`.
    async fn state(&self) -> Result<SyncState, SyncError> {
        self.call("sync_state", json!({})).await
    }

    /// `sync_wipe()`.
    async fn wipe(&self) -> Result<(), SyncError> {
        self.call("sync_wipe", json!({})).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Empty values (the committed `sync.toml`) mean "not configured".
    #[test]
    fn config_parse() {
        let template = "clerk_frontend_api = \"\"\nsupabase_url = \"https://x\"\n";
        assert!(matches!(
            SyncConfig::parse(template),
            Err(SyncError::NotConfigured)
        ));
        let c = SyncConfig::parse(
            "# comment\nclerk_frontend_api = \"a.clerk\"\nclerk_client_id=\"id\"\n\
             supabase_url = \"https://x.supabase.co\"\nsupabase_anon_key = \"k\"\n",
        )
        .unwrap();
        assert_eq!(c.supabase_url, "https://x.supabase.co");
        assert_eq!(c.clerk_client_id, "id");
    }

    /// Replies shaped like the SQL functions' output parse into the types.
    #[test]
    fn wire_shapes_parse() {
        let page: WirePage = serde_json::from_str(
            r#"{"generation":2,"cursor":9,"records":[{"id":"10000000-0000-0000-0000-000000000001",
               "epoch":1,"updated_at":5,"deleted":false,"sealed":"AAEC"}]}"#,
        )
        .unwrap();
        assert_eq!(page.records[0].sealed, vec![0, 1, 2]);
        let dev = DevicePublic {
            id: Uuid::nil(),
            kem: crate::sync::crypto::KemKeyPair::generate().public,
            sign: crate::sync::crypto::SignKeyPair::generate().public,
        };
        let row = json!({
            "id": Uuid::nil(), "device": dev, "commitment": B64.encode([7u8; 32]),
            "approver": null, "approver_nonce": null, "revealed_nonce": null,
            "state": "pending", "created_at": 1,
        });
        let req: DeviceRequest = serde_json::from_value(row).unwrap();
        assert_eq!(req.commitment, [7; 32]);
        assert_eq!(req.state, RequestState::Pending);
        let none: Option<TrustList> = serde_json::from_slice(b"null").unwrap();
        assert!(none.is_none());
    }
}
