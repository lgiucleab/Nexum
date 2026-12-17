//! The built-in catalogue: well-known remote MCP connectors (one-click Add)
//! and the AI providers OpenCode can sign in to. The addresses live here, not
//! in the frontend, so a click can only ever add one of these exact servers.
//! Sign-in to a connector or a provider is always done by the CLI itself.

use super::MarketError;
use crate::adapters::ClientKind;
use std::ffi::OsString;

/// Connector id (also the server name written to the CLI's config) and its
/// streamable-HTTP address.
pub const CONNECTORS: &[(&str, &str)] = &[
    ("github", "https://api.githubcopilot.com/mcp/"),
    ("linear", "https://mcp.linear.app/mcp"),
    ("notion", "https://mcp.notion.com/mcp"),
    ("sentry", "https://mcp.sentry.dev/mcp"),
    ("supabase", "https://mcp.supabase.com/mcp"),
    ("stripe", "https://mcp.stripe.com"),
    ("vercel", "https://mcp.vercel.com"),
    ("figma", "https://mcp.figma.com/mcp"),
    ("atlassian", "https://mcp.atlassian.com/v1/mcp"),
    ("asana", "https://mcp.asana.com/v2/mcp"),
    ("cloudflare-docs", "https://docs.mcp.cloudflare.com/mcp"),
    ("huggingface", "https://huggingface.co/mcp"),
    ("paypal", "https://mcp.paypal.com/mcp"),
];

/// OpenCode provider ids (models.dev ids) offered for sign-in: only those that
/// take a plain API key (OpenCode is for building with your own key). Anthropic,
/// OpenAI and Google are left out: Claude, Codex and Gemini accounts cover them.
pub const PROVIDERS: &[&str] = &[
    "openrouter",
    "groq",
    "mistral",
    "deepseek",
    "xai",
    "togetherai",
    "fireworks-ai",
    "cerebras",
    "deepinfra",
    "perplexity",
    "moonshotai",
    "zai",
];

/// The CLI arguments that add catalogue connector `id` for every user of
/// this account (user scope), in `client`'s own syntax.
pub fn connector_args(client: ClientKind, id: &str) -> Result<Vec<OsString>, MarketError> {
    let (name, url) = CONNECTORS
        .iter()
        .find(|(k, _)| *k == id)
        .ok_or_else(|| MarketError::InvalidId(id.into()))?;
    let args: Vec<&str> = match client {
        ClientKind::Claude | ClientKind::Gemini => vec![
            "mcp",
            "add",
            "--scope",
            "user",
            "--transport",
            "http",
            name,
            url,
        ],
        ClientKind::Codex | ClientKind::OpenCode => vec!["mcp", "add", name, "--url", url],
    };
    Ok(args.into_iter().map(OsString::from).collect())
}

/// `opencode auth login --provider <id>`: OpenCode asks for the key or opens
/// the provider's sign-in itself. Only OpenCode has providers.
pub fn provider_login_args(client: ClientKind, id: &str) -> Result<Vec<OsString>, MarketError> {
    if client != ClientKind::OpenCode {
        return Err(MarketError::Unsupported);
    }
    let id = PROVIDERS
        .iter()
        .find(|p| **p == id)
        .ok_or_else(|| MarketError::InvalidId(id.into()))?;
    Ok(["auth", "login", "--provider", id]
        .into_iter()
        .map(OsString::from)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The arguments as plain strings, for comparing.
    fn s(v: Vec<OsString>) -> Vec<String> {
        v.into_iter().map(|a| a.into_string().unwrap()).collect()
    }

    #[test]
    fn connector_args_follow_each_cli() {
        assert_eq!(
            s(connector_args(ClientKind::Claude, "linear").unwrap()),
            [
                "mcp",
                "add",
                "--scope",
                "user",
                "--transport",
                "http",
                "linear",
                "https://mcp.linear.app/mcp"
            ]
        );
        assert_eq!(
            s(connector_args(ClientKind::Codex, "linear").unwrap()),
            [
                "mcp",
                "add",
                "linear",
                "--url",
                "https://mcp.linear.app/mcp"
            ]
        );
        assert_eq!(
            s(connector_args(ClientKind::OpenCode, "notion").unwrap()),
            [
                "mcp",
                "add",
                "notion",
                "--url",
                "https://mcp.notion.com/mcp"
            ]
        );
        assert_eq!(
            s(connector_args(ClientKind::Gemini, "stripe").unwrap())[6..],
            ["stripe", "https://mcp.stripe.com"]
        );
    }

    #[test]
    fn only_catalogue_connectors_and_providers_run() {
        assert!(matches!(
            connector_args(ClientKind::Claude, "evil; rm -rf ~"),
            Err(MarketError::InvalidId(_))
        ));
        assert!(matches!(
            provider_login_args(ClientKind::OpenCode, "--help"),
            Err(MarketError::InvalidId(_))
        ));
        // Claude is its own account kind, not an OpenCode provider.
        assert!(matches!(
            provider_login_args(ClientKind::OpenCode, "anthropic"),
            Err(MarketError::InvalidId(_))
        ));
        assert!(matches!(
            provider_login_args(ClientKind::Claude, "openrouter"),
            Err(MarketError::Unsupported)
        ));
        assert_eq!(
            s(provider_login_args(ClientKind::OpenCode, "openrouter").unwrap()),
            ["auth", "login", "--provider", "openrouter"]
        );
    }

    #[test]
    fn catalogue_addresses_are_https() {
        for (id, url) in CONNECTORS {
            assert!(url.starts_with("https://"), "{id}");
        }
    }
}
