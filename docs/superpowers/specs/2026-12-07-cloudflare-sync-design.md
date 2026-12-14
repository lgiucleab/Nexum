# Sync backend on Cloudflare (replaces Supabase and Clerk)

Supersedes the "Supabase" and "Sign-in flow" parts of `2026-12-06-sync-design.md`. Everything else in that spec (keys, pairing, records, merge, screens) is unchanged.

## Intent

The owner wants the whole sync backend on Cloudflare: storage, live "pull now" pings and sign-in. Clerk and Supabase go away. It must run on Cloudflare's **free plan** only; paying is an anti-goal. CI stays on GitHub Actions.

## Goals

- One Cloudflare Worker is the whole server: sign-in (Better Auth), the sync API and live pings.
- Sign-in with **GitHub or Google** (owner's decision), through the system browser, as today.
- Same server contract as today (`SyncTransport`, `FakeServer`, `tests/sync_contract.rs`), so the sync engine, crypto, pairing and screens don't change.
- Fits inside the free limits, and fails safely (sync pauses, nothing is lost) when a daily limit runs out.

## Non-goals

- Data migration: the Supabase project has 0 users and 0 records.
- Account linking: a GitHub sign-in and a Google sign-in are two separate sync spaces (engineer's call; linking needs its own screens and trust rules).
- Email sign-in (magic link or code): Cloudflare Email Sending only reaches verified addresses on the free plan.
- Billing. The Clerk `sync` metadata flag goes away with Clerk; the billing phase adds a server-side gate (engineer's call).
- Deleting the Supabase project and the Clerk app: the owner does that once Cloudflare sync works.

## Anti-goals

- Any paid Cloudflare feature, or anything that bills automatically when a limit is passed.
- The server seeing synced content or anything it doesn't need. Better Auth stores only what its user table requires (provider id, email, name); sync storage holds ciphertext only.
- Secrets (OAuth client secrets, the token-signing secret) in chat, the repo, `sync.toml` or logs.

## Constraints

- **Free-plan limits** (checked 2026-12-07):
  - Workers: 100k requests/day, 10 ms CPU per request.
  - SQLite Durable Objects: 100k requests/day, 5M rows read and 100k rows written per day, 5 GB stored in total, 1 GB per object.
  - When a daily limit runs out, requests fail until 00:00 UTC; nothing is billed.
- CLAUDE.md rules: no CLI credentials touched (the Worker only handles Nexum's own sign-in), en/es strings, English repo, header and doc comments, three OSes.
- `wrangler login` and `wrangler secret put` are run by the owner; Claude never sees the secrets.

## Approaches (owner's decision: A)

- **A. One SQLite Durable Object per user (chosen).** The Worker checks the token and forwards each call to the user's object, which holds that user's tables and live-ping sockets. Each object runs one call at a time, so it needs no lock and no row-level security. Cost: the 15 Postgres functions become TypeScript methods.
- **B. One shared D1 database, plus a Durable Object for pings.** The SQL ports almost as-is, but D1 has no lock spanning a whole call, all users share one 500 MB database, and it means two storage systems.
- **C. D1 only, devices poll.** The simplest code, but polling uses up the 100k requests/day with a few dozen devices.

## Design

### Layout

- `worker/`: its own `package.json` (bun), `wrangler.toml`, `src/index.ts` (routing, auth), `src/user.ts` (the `UserSync` Durable Object), `src/oauth.ts`, `test/`.
- Language: TypeScript (engineer's call: Cloudflare's first-class language).
- Address: `https://sync.nexumai.dev`, a custom domain on the Worker (free). It was `https://nexum-sync.<owner-subdomain>.workers.dev` until 2026-12-14; tokens carry the address, so v0.1.0 has to update and sign in again.
- `wrangler.toml`: Durable Object binding `USER` → class `UserSync`, migration `new_sqlite_classes = ["UserSync"]`. Public vars: `GITHUB_CLIENT_ID`, `GOOGLE_CLIENT_ID`.
- Bindings: D1 `AUTH_DB` for Better Auth (see Sign-in).

### Sign-in (Better Auth, owner's decision)

[Better Auth](https://better-auth.com) runs inside the Worker and owns accounts and sessions. The app keeps its loopback PKCE flow (`REDIRECT_PORTS` 53682..=53691); only the server URLs change.

- **Storage:** a D1 database `nexum-auth` (binding `AUTH_DB`) holds Better Auth's tables (users, accounts, sessions, verification, OAuth clients, signing keys). Its schema comes from the Better Auth CLI and lives in `worker/migrations/`.
- **Providers:** `socialProviders` GitHub and Google. Email and password are off (the free plan can't send verification email).
- **Desktop client:** the `oauthProvider` plugin (OAuth 2.1) plus the `jwt` plugin. Nexum is registered once as a public client (`token_endpoint_auth_method: "none"`, PKCE required) with redirect URIs `http://127.0.0.1:<port>/callback` for each port in `REDIRECT_PORTS`. Scopes: `openid offline_access`.
- **Flow:**
  1. The app opens Better Auth's authorize endpoint with its PKCE challenge and state.
  2. With no session, Better Auth sends the browser to `loginPage`, a small chooser page the Worker serves (English or Spanish, from `Accept-Language`). Each button calls Better Auth's social sign-in:

     ```
     ┌──────────────────────────────┐
     │  Sign in to Nexum            │
     │  [  Continue with GitHub  ]  │
     │  [  Continue with Google  ]  │
     └──────────────────────────────┘
     ```

  3. After GitHub or Google, Better Auth finishes the authorize step and redirects to the app's loopback with a code.
  4. The app swaps the code (plus PKCE verifier) at the token endpoint for an access token (a short-lived JWT signed by the `jwt` plugin) and a refresh token. Refresh and sign-out use the token and revoke endpoints.
- **User id:** the token's `sub` (Better Auth's user id) names the user's Durable Object. A person signing in with GitHub and with Google gets two users (no linking, engineer's call).
- **Cheap checks:** sync calls verify the JWT against the cached JWKS with `jose` and never load Better Auth's database, so they stay inside the 10 ms CPU limit. Only sign-in, refresh and sign-out run Better Auth.
- **Secrets** (owner sets them with `wrangler secret put`): `BETTER_AUTH_SECRET`, `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_SECRET`. Client ids are public vars.
- **Version check:** endpoint paths and plugin options differ between Better Auth versions; the builder pins one version and follows its docs.

### API

- `POST /v1/<fn>` with `Authorization: Bearer <access token>`.
- `<fn>` is one of: `push`, `pull`, `rotate`, `state`, `wipe`, `trust_get`, `trust_put`, `device_request`, `device_answer`, `device_reveal`, `device_approve`, `device_reject`, `device_remove`, `devices`, `handouts`, `recovery_get`, `recovery_put`.
- Bodies and replies are the same JSON as the current Postgres functions' named arguments and results.
- Status codes are kept, so the client's error mapping stays: 400 Invalid, 401 Unauthorized, 409 Conflict, 410 Wiped, anything else Server.
- The Worker verifies the JWT, then calls `env.USER.get(env.USER.idFromName(sub))` and that object's method.

### `UserSync` Durable Object

- **Tables:** the same as `0002_sync.sql`, minus the `user_id` column: `state`, `records`, `trust`, `devices`, `device_keys`, `recovery`, plus `refresh_tokens`. It is created on first use.
- **Rules:** each method ports one SQL function's rules exactly, with the same messages: epochs, last-writer-wins, final deletion, trust-list compare-and-swap, pairing states, `PUSH_MAX` 200, `PULL_MAX` 500, wipe bumps the generation.
- **No lock needed:** the object handles one request at a time, so the advisory lock goes. Each method runs inside `ctx.storage.transactionSync`.
- **Storage cap:** 100 MB of sealed bytes per user. Past it, `push` returns 400 `storage quota`. Engineer's call: one user can't fill the shared 5 GB.

### Live pings

- **Connecting:** `GET /v1/live` is a WebSocket upgrade with the bearer token in the handshake header. The object accepts it with `ctx.acceptWebSocket` (hibernation) and stores the token's `exp` on the socket.
- **Sending:** after any write that another device should see, the object sends `pull` to every socket. That covers push, rotate, wipe, trust_put and the device_* calls.
- **Keep-alive:** `setWebSocketAutoResponse("ping" → "pong")` answers heartbeats without waking the object.
- **Expiry:** a socket past its `exp` is closed when it next speaks. The client already reconnects with a fresh token before expiry.
- **Client:** `realtime.rs` drops the Phoenix framing and becomes a plain socket: connect, send `ping` every 30 s, and treat `pull` as "pull now". `tokio-tungstenite` stays.

### Client changes (Rust)

- `sync.toml` becomes two public lines, `sync_url` and `client_id` (the Nexum OAuth client registered in Better Auth).
- `auth.rs`:
  - The Clerk URLs become Better Auth's authorize, token and revoke endpoints.
  - Revoke on sign-out.
  - The token row is renamed (`session_tokens`).
  - `allowed()` and the `sync_flag` go.
- `transport.rs`:
  - `SupabaseTransport` becomes `CloudflareTransport`, posting to `/v1/<fn>` without the `apikey` header.
  - `SupabaseToken` (the token exchange) is deleted.
  - The `TokenSource` is the auth session itself.
- `commands.rs` wiring, `spike_sync_auth.rs`, `sync_auth.rs` and the doc comments get updated.
- No UI change in the app: "Sign in" opens the browser as today.

### Removed

`supabase/` (migration, pgTAP tests, `sync-token` function), the uncommitted Supabase token-exchange work, the `.gitignore` lines for Supabase files, and every Clerk/Supabase mention in code and docs.

### Tests

- **Worker:** Vitest with `@cloudflare/vitest-pool-workers`. The 73 pgTAP assertions are ported to `UserSync` tests, plus tests for the sign-in wiring (PKCE required, only loopback redirects on allowed ports, JWT checks on the sync API) and the ping socket.
- **Rust:** unit tests against local TCP stand-ins, as today.
- **Live:** `sync_contract.rs` gains an `#[ignore]` run against `wrangler dev`. The spike signs in for real against the deployed Worker.
- **CI:** a `worker` job on GitHub Actions (bun install, typecheck, lint, Vitest).

### Owner steps (Claude can't do these)

1. Run `bun x wrangler login`.
2. Create the GitHub OAuth App (callback `https://<worker>/auth/callback/github`) and the Google OAuth client (Web app, same path with `/google`; consent screen in production, `openid` only).
3. Run `wrangler secret put` for the three secrets, and `wrangler d1 create nexum-auth`.

Claude deploys with `wrangler deploy` once the owner has logged in.

## Left to the builder

- The exact SQLite DDL and index choices inside the object.
- The chooser page markup (plain HTML, no framework).
- The Worker's ESLint/Prettier setup, matching the repo's.
- Docs: `DESIGN.md`, `SPIKES.md`, README sync section.
