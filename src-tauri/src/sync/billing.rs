//! Nexum Pro (sync between computers), sold through Stripe. The app
//! only asks the sync server: the caller's plan, a checkout link and a
//! subscription-management link (the checkout opens in a small Nexum window,
//! the management page in the default browser). Card
//! details never pass through the app or the server.

use super::SyncError;
use super::auth::AppAuth;
use super::transport::TokenSource;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// The caller's plan (the server's `/v1/plan`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    /// Sync may run: on trial, paid, or cancelled but not yet ended.
    pub pro: bool,
    /// Stripe's status (`trialing`, `active`, `past_due`, `canceled`…); `None` with no subscription.
    pub status: Option<String>,
    /// `monthly` or `yearly`.
    pub plan: Option<String>,
    pub renews_at: Option<String>,
    /// Set when cancelled: Pro stays until then.
    pub ends_at: Option<String>,
    pub trial_ends_at: Option<String>,
}

/// `POST /v1/<f>` with the account's token; the JSON reply. 402 is
/// `ProRequired`, 401/403 `Unauthorized`, 503 `BillingNotSetUp`.
async fn call(auth: &AppAuth, f: &str, args: Value) -> Result<Value, SyncError> {
    let token = auth.token().await?;
    let resp = auth
        .http()
        .post(format!("{}/v1/{f}", auth.config().base()))
        .bearer_auth(token)
        .json(&args)
        .send()
        .await
        .map_err(|e| SyncError::Network(e.to_string()))?;
    match resp.status().as_u16() {
        200..=299 => resp
            .json()
            .await
            .map_err(|e| SyncError::Server(format!("{f}: bad reply: {e}"))),
        401 | 403 => Err(SyncError::Unauthorized),
        402 => Err(SyncError::ProRequired),
        503 => Err(SyncError::BillingNotSetUp),
        s => Err(SyncError::Server(format!("{f}: {s}"))),
    }
}

/// The signed-in user's plan.
pub async fn plan(auth: &AppAuth) -> Result<Plan, SyncError> {
    serde_json::from_value(call(auth, "plan", json!({})).await?)
        .map_err(|e| SyncError::Server(format!("plan: bad reply: {e}")))
}

/// The `url` field of a reply, if it is an https link.
fn https_url(v: &Value) -> Result<String, SyncError> {
    v["url"]
        .as_str()
        .filter(|u| u.starts_with("https://"))
        .map(String::from)
        .ok_or_else(|| SyncError::Server("no link in the reply".into()))
}

/// A checkout link for `plan` (`monthly` or `yearly`), tied to this account.
pub async fn checkout_url(auth: &AppAuth, plan: &str) -> Result<String, SyncError> {
    https_url(&call(auth, "checkout", json!({ "plan": plan })).await?)
}

/// A link to manage (change, cancel) the subscription.
pub async fn portal_url(auth: &AppAuth) -> Result<String, SyncError> {
    https_url(&call(auth, "billing_portal", json!({})).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_reads_the_server_reply() {
        let p: Plan = serde_json::from_value(json!({
            "pro": true, "status": "trialing", "plan": "yearly",
            "renewsAt": null, "endsAt": null, "trialEndsAt": "2027-01-01T00:00:00Z"
        }))
        .unwrap();
        assert!(p.pro);
        assert_eq!(p.plan.as_deref(), Some("yearly"));
    }

    #[test]
    fn only_https_links_are_opened() {
        assert!(https_url(&json!({ "url": "https://pay.example/1" })).is_ok());
        assert!(https_url(&json!({ "url": "file:///etc/passwd" })).is_err());
        assert!(https_url(&json!({})).is_err());
    }
}
