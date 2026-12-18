//! The sync server interface and its Cloudflare implementation.
//!
//! `SyncTransport` mirrors the server functions of the `UserSync` Durable
//! Object (`worker/src/user.ts`) one to one. The server is dumb storage:
//! it enforces only ordering rules (epochs, last-writer-wins, final deletion,
//! compare-and-swap on the trust list, pairing states). Everything that
//! matters for trust (signatures, the pairing code, decryption) is checked by
//! the clients, so a hostile server can withhold data but can't add a key or
//! a device. `CloudflareTransport` calls them as `POST /v1/<fn>` on the sync
//! Worker with the user's Nexum access token; the in-memory
//! `fake_server::FakeServer` implements the same rules for tests.

use std::time::Duration;

use async_trait::async_trait;
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use super::SyncError;
use super::crypto::{DevicePublic, PairingNonce, SignPublic, Signature};
use super::keys::{Handout, TrustList};
use super::records::RemoteRecord;

/// Most records one `push` may carry (the server refuses more).
pub const PUSH_MAX: usize = 200;
/// Most records one `pull` page returns (the server caps the limit).
pub const PULL_MAX: u32 = 500;

/// How long one server call may take.
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);

/// Where the sync server is and the app's public OAuth client id. Both are
/// public by design (shipped in every client); nothing here is a secret.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SyncConfig {
    /// The sync Worker's URL, e.g. `https://nexum-sync.example.workers.dev`.
    pub sync_url: String,
    /// The app's client id in the Worker's Better Auth (`nexum-desktop`).
    pub client_id: String,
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
                "sync_url" => c.sync_url = v.trim_end_matches('/').to_string(),
                "client_id" => c.client_id = v,
                _ => {}
            }
        }
        if c.sync_url.is_empty() || c.client_id.is_empty() {
            return Err(SyncError::NotConfigured);
        }
        Ok(c)
    }

    /// The sync API's base URL without a trailing slash.
    pub fn base(&self) -> &str {
        self.sync_url.trim_end_matches('/')
    }

    /// The sync API as an OAuth resource: the audience of the app's tokens.
    pub fn resource(&self) -> String {
        format!("{}/v1", self.base())
    }
}

/// Supplies a fresh access token for each server call (`AppAuth`, in the app).
#[async_trait]
pub trait TokenSource: Send + Sync {
    /// A currently valid bearer token for the signed-in user.
    async fn token(&self) -> Result<String, SyncError>;
}

#[async_trait]
impl<T: TokenSource + ?Sized> TokenSource for std::sync::Arc<T> {
    /// Delegates to the shared source (the app's one `AppAuth`).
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
    /// Claims queued prompt `item` for `device`: true if this device may send
    /// it (first claimer, or the same device again).
    async fn queue_claim(&self, item: Uuid, device: Uuid) -> Result<bool, SyncError>;
    /// Deletes the account: every stored row and the sign-in, leaving a
    /// tombstone that refuses later calls with `AccountDeleted`. Deleting a
    /// deleted account succeeds.
    async fn account_delete(&self) -> Result<(), SyncError>;
    /// Registers `hash` (hex SHA-256 of this device's secret) for `device`,
    /// with `sig` over `enroll_message`. `Removed` unless the device is
    /// Active in the stored trust list and `sig` is its own.
    async fn enroll(&self, device: Uuid, hash: &str, sig: &Signature) -> Result<(), SyncError>;
    /// `trust_put` from a device that isn't enrolled yet, joining with the
    /// recovery key: `proof` is the recovery key's signature over
    /// `recovery_join_message(expected_version)`.
    async fn trust_put_recovered(
        &self,
        expected_version: u64,
        list: &TrustList,
        proof: &Signature,
    ) -> Result<(), SyncError>;
    /// The device credentials sent with every later call (`None` to stop).
    fn set_device(&self, device: Option<(Uuid, String)>);
}

/// What a device signs to enroll its secret's `hash`.
pub fn enroll_message(device: Uuid, hash: &str) -> String {
    format!("nexum/v1/enroll:{device}:{hash}")
}

/// What the recovery key signs to let a joining device extend the trust list.
pub fn recovery_join_message(expected_version: u64) -> String {
    format!("nexum/v1/recovery-join:{expected_version}")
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

/// Talks to the sync Worker.
pub struct CloudflareTransport {
    http: reqwest::Client,
    /// Worker URL without a trailing slash.
    base: String,
    token: Box<dyn TokenSource>,
    /// This device's id and secret, sent so the server accepts its writes.
    device: std::sync::RwLock<Option<(Uuid, String)>>,
}

impl CloudflareTransport {
    /// A transport for the Worker in `cfg`; `NotConfigured` if its URL is empty.
    pub fn new(cfg: &SyncConfig, token: Box<dyn TokenSource>) -> Result<Self, SyncError> {
        if cfg.sync_url.is_empty() {
            return Err(SyncError::NotConfigured);
        }
        let http = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .user_agent(concat!("Nexum/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| SyncError::Network(e.to_string()))?;
        Ok(Self {
            http,
            base: cfg.base().to_string(),
            token,
            device: std::sync::RwLock::new(None),
        })
    }

    /// Calls server function `f` with named `args` and parses its JSON result
    /// (an empty body reads as `null`). Errors map from the HTTP status:
    /// 400 `Invalid`, 401 `account deleted` `AccountDeleted` (the deleted
    /// account's tombstone), other 401/403 `Unauthorized`, 409 `Conflict`, 410 `Wiped`,
    /// anything else `Server`. That includes 429 and 5xx from Cloudflare when
    /// the free plan's daily limit is used up: the engine retries later and
    /// the user stays signed in.
    async fn call<T: DeserializeOwned>(&self, f: &str, args: Value) -> Result<T, SyncError> {
        let token = self.token.token().await?;
        let mut req = self.http.post(format!("{}/v1/{f}", self.base));
        if let Some((id, key)) = &*self.device.read().unwrap_or_else(|p| p.into_inner()) {
            req = req
                .header("x-nexum-device", id.to_string())
                .header("x-nexum-device-key", key);
        }
        let resp = req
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
            // The Worker's refusals are `{"message": ...}`.
            let msg = serde_json::from_slice::<Value>(&body)
                .ok()
                .and_then(|v| v["message"].as_str().map(String::from))
                .unwrap_or_else(|| String::from_utf8_lossy(&body).into_owned());
            return Err(match status.as_u16() {
                400 => SyncError::Invalid(format!("{f}: {msg}")),
                401 if msg == "account deleted" => SyncError::AccountDeleted,
                // The server's answer to a write from a device it doesn't know.
                403 if msg == "device not enrolled" => SyncError::Removed,
                401 | 403 => SyncError::Unauthorized,
                402 => SyncError::ProRequired,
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
impl SyncTransport for CloudflareTransport {
    /// `push(generation, records)`.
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
        self.call("push", json!({ "generation": generation, "records": wire }))
            .await
    }

    /// `pull(after, lim)`.
    async fn pull(&self, after: i64, limit: u32) -> Result<PullPage, SyncError> {
        let page: WirePage = self
            .call(
                "pull",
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

    /// `rotate(epoch, handouts, recovery)`.
    async fn rotate(
        &self,
        epoch: u32,
        handouts: &[Handout],
        recovery: &Handout,
    ) -> Result<(), SyncError> {
        let args = json!({ "epoch": epoch, "handouts": handouts, "recovery": recovery });
        self.call("rotate", args).await
    }

    /// `trust_get()`.
    async fn trust_get(&self) -> Result<Option<TrustList>, SyncError> {
        self.call("trust_get", json!({})).await
    }

    /// `trust_put(expected_version, list)`.
    async fn trust_put(&self, expected_version: u64, list: &TrustList) -> Result<(), SyncError> {
        let args = json!({ "expected_version": expected_version, "list": list });
        self.call("trust_put", args).await
    }

    /// `device_request(device, commitment)`.
    async fn request_device(
        &self,
        device: &DevicePublic,
        commitment: &[u8; 32],
    ) -> Result<Uuid, SyncError> {
        let args = json!({ "device": device, "commitment": B64.encode(commitment) });
        self.call("device_request", args).await
    }

    /// `device_answer(request, approver, nonce)`.
    async fn answer_device(
        &self,
        request: Uuid,
        approver: &SignPublic,
        nonce: &PairingNonce,
    ) -> Result<(), SyncError> {
        let args = json!({ "request": request, "approver": approver, "nonce": nonce });
        self.call("device_answer", args).await
    }

    /// `device_reveal(request, nonce)`.
    async fn reveal_device(&self, request: Uuid, nonce: &PairingNonce) -> Result<(), SyncError> {
        let args = json!({ "request": request, "nonce": nonce });
        self.call("device_reveal", args).await
    }

    /// `device_approve(request, handouts)`.
    async fn approve_device(&self, request: Uuid, handouts: &[Handout]) -> Result<(), SyncError> {
        let args = json!({ "request": request, "handouts": handouts });
        self.call("device_approve", args).await
    }

    /// `device_reject(request)`.
    async fn reject_device(&self, request: Uuid) -> Result<(), SyncError> {
        self.call("device_reject", json!({ "request": request }))
            .await
    }

    /// `device_remove(device)`.
    async fn remove_device(&self, device: Uuid) -> Result<(), SyncError> {
        self.call("device_remove", json!({ "device": device }))
            .await
    }

    /// `devices()`.
    async fn devices(&self) -> Result<Vec<DeviceRequest>, SyncError> {
        self.call("devices", json!({})).await
    }

    /// `handouts(device)`.
    async fn handouts(&self, device: Uuid) -> Result<Vec<Handout>, SyncError> {
        self.call("handouts", json!({ "device": device })).await
    }

    /// `recovery_get()`.
    async fn recovery_get(&self) -> Result<Option<DevicePublic>, SyncError> {
        self.call("recovery_get", json!({})).await
    }

    /// `recovery_put(public_key)`.
    async fn recovery_put(&self, public: &DevicePublic) -> Result<(), SyncError> {
        self.call("recovery_put", json!({ "public_key": public }))
            .await
    }

    /// `state()`.
    async fn state(&self) -> Result<SyncState, SyncError> {
        self.call("state", json!({})).await
    }

    /// `wipe()`.
    async fn wipe(&self) -> Result<(), SyncError> {
        self.call("wipe", json!({})).await
    }

    /// `queue_claim(id, device)`.
    async fn queue_claim(&self, item: Uuid, device: Uuid) -> Result<bool, SyncError> {
        #[derive(Deserialize)]
        struct Won {
            won: bool,
        }
        let r: Won = self
            .call("queue_claim", json!({ "id": item, "device": device }))
            .await?;
        Ok(r.won)
    }

    /// `POST /v1/account_delete` (204).
    async fn account_delete(&self) -> Result<(), SyncError> {
        self.call("account_delete", json!({})).await
    }

    /// `device_enroll(device, hash, sig)`.
    async fn enroll(&self, device: Uuid, hash: &str, sig: &Signature) -> Result<(), SyncError> {
        let args = json!({ "device": device, "hash": hash, "sig": sig });
        self.call::<Value>("device_enroll", args).await.map(|_| ())
    }

    /// `trust_put` with the recovery key's `recovery_proof`.
    async fn trust_put_recovered(
        &self,
        expected_version: u64,
        list: &TrustList,
        proof: &Signature,
    ) -> Result<(), SyncError> {
        let args =
            json!({ "expected_version": expected_version, "list": list, "recovery_proof": proof });
        self.call::<Value>("trust_put", args).await.map(|_| ())
    }

    /// Remembers the credentials for `call`.
    fn set_device(&self, device: Option<(Uuid, String)>) {
        *self.device.write().unwrap_or_else(|p| p.into_inner()) = device;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fixed token source.
    struct Fixed;

    #[async_trait]
    impl TokenSource for Fixed {
        async fn token(&self) -> Result<String, SyncError> {
            Ok("tok".into())
        }
    }

    /// A one-route stand-in for the Worker: answers every request with
    /// `status` and `body`, and sends each request head on `seen`.
    async fn fake_worker(
        status: u16,
        body: &'static str,
    ) -> (String, tokio::sync::mpsc::UnboundedReceiver<String>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let _ = tx.send(String::from_utf8_lossy(&buf[..n]).to_lowercase());
                let reply = format!(
                    "HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(reply.as_bytes()).await;
            }
        });
        (url, rx)
    }

    /// A transport against the stand-in at `url`.
    fn transport(url: &str) -> CloudflareTransport {
        let cfg = SyncConfig {
            sync_url: url.into(),
            client_id: "nexum-desktop".into(),
        };
        CloudflareTransport::new(&cfg, Box::new(Fixed)).unwrap()
    }

    #[tokio::test]
    async fn posts_to_v1_without_prefix() {
        let (url, mut seen) = fake_worker(200, r#"{"generation":3,"current_epoch":1}"#).await;
        let st = transport(&url).state().await.unwrap();
        assert_eq!(st.generation, 3);
        let head = seen.recv().await.unwrap();
        assert!(head.starts_with("post /v1/state "), "{head}");
        assert!(head.contains("authorization: bearer tok"));
        assert!(!head.contains("apikey"));
    }

    #[tokio::test]
    async fn status_429_is_server_not_unauthorized() {
        let (url, _) = fake_worker(429, "rate limited").await;
        assert!(matches!(
            transport(&url).state().await,
            Err(SyncError::Server(_))
        ));
    }

    #[tokio::test]
    async fn status_410_is_wiped_and_409_carries_the_message() {
        let (url, _) = fake_worker(410, r#"{"message":"wiped"}"#).await;
        assert!(matches!(
            transport(&url).wipe().await,
            Err(SyncError::Wiped)
        ));
        let (url, _) = fake_worker(409, r#"{"message":"trust list is at version 3"}"#).await;
        let e = transport(&url).trust_get().await.unwrap_err();
        assert!(matches!(e, SyncError::Conflict(m) if m == "trust list is at version 3"));
    }

    /// The tombstone's 401 is a deletion; any other 401 is a plain sign-out.
    #[tokio::test]
    async fn status_401_account_deleted_maps_to_account_deleted() {
        let (url, mut seen) = fake_worker(401, r#"{"message":"account deleted"}"#).await;
        let t = transport(&url);
        assert!(matches!(t.state().await, Err(SyncError::AccountDeleted)));
        t.account_delete().await.unwrap_err();
        let head = seen.recv().await.unwrap();
        assert!(head.starts_with("post /v1/state "), "{head}");
        let head = seen.recv().await.unwrap();
        assert!(head.starts_with("post /v1/account_delete "), "{head}");
        let (url, _) = fake_worker(401, r#"{"message":"unauthorized"}"#).await;
        assert!(matches!(
            transport(&url).state().await,
            Err(SyncError::Unauthorized)
        ));
    }

    /// Device credentials go out on every call once set; the server's
    /// refusal of an unknown device reads as `Removed`.
    #[tokio::test]
    async fn sends_device_credentials_and_maps_not_enrolled() {
        let (url, mut seen) = fake_worker(200, r#"{"generation":3,"current_epoch":1}"#).await;
        let t = transport(&url);
        t.state().await.unwrap();
        assert!(!seen.recv().await.unwrap().contains("x-nexum-device"));
        let id = Uuid::now_v7();
        t.set_device(Some((id, "s3cret".into())));
        t.state().await.unwrap();
        let head = seen.recv().await.unwrap();
        assert!(head.contains(&format!("x-nexum-device: {id}")), "{head}");
        assert!(head.contains("x-nexum-device-key: s3cret"), "{head}");
        let (url, _) = fake_worker(403, r#"{"message":"device not enrolled"}"#).await;
        assert!(matches!(
            transport(&url).wipe().await,
            Err(SyncError::Removed)
        ));
    }

    /// Empty values (the committed `sync.toml`) mean "not configured".
    #[test]
    fn config_parse() {
        let template = "sync_url = \"\"\nclient_id = \"nexum-desktop\"\n";
        assert!(matches!(
            SyncConfig::parse(template),
            Err(SyncError::NotConfigured)
        ));
        let c = SyncConfig::parse(
            "# comment\nsync_url = \"https://s.example.dev/\"\nclient_id=\"nexum-desktop\"\n",
        )
        .unwrap();
        assert_eq!(c.base(), "https://s.example.dev");
        assert_eq!(c.resource(), "https://s.example.dev/v1");
        assert_eq!(c.client_id, "nexum-desktop");
    }

    /// Replies shaped like the server functions' output parse into the types.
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
