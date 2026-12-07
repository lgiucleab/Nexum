-- The Nexum desktop app as a public OAuth client: no secret, PKCE required,
-- native (so any loopback port matches the registered redirect, RFC 8252).
-- Its id is public and also set as NEXUM_CLIENT_ID in wrangler.toml.
INSERT INTO "oauthClient" (
  "id", "clientId", "name", "redirectUris", "scopes", "grantTypes", "responseTypes",
  "tokenEndpointAuthMethod", "applicationType", "requirePKCE", "skipConsent", "disabled"
) VALUES (
  'nexum-desktop', 'nexum-desktop', 'Nexum', '["http://127.0.0.1:53682/callback"]',
  '["openid","email","offline_access"]', '["authorization_code","refresh_token"]', '["code"]',
  'none', 'native', 1, 0, 0
);
