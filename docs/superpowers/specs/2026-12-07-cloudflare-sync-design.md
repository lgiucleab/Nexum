# Sync backend on Cloudflare (replaces Supabase and Clerk)

Supersedes the "Supabase" and "Sign-in flow" parts of `2026-12-06-sync-design.md`. Everything else in that spec (keys, pairing, records, merge, screens) is unchanged.

## Intent

The owner wants the whole sync backend on Cloudflare: storage, live "pull now" pings and sign-in. Clerk and Supabase go away. It must run on Cloudflare's **free plan** only; paying is an anti-goal. CI stays on GitHub Actions.

## Goals

- One Cloudflare Worker is the whole server: sign-in, the sync API and live pings.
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
- The server seeing content, names, emails or anything it doesn't need. The Worker stores only the provider's numeric/opaque user id.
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
- Address: `https://nexum-sync.<owner-subdomain>.workers.dev` (free).
- `wrangler.toml`: Durable Object binding `USER` → class `UserSync`, migration `new_sqlite_classes = ["UserSync"]`. Public vars: `GITHUB_CLIENT_ID`, `GOOGLE_CLIENT_ID`.
- Worker secrets, set by the owner: `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET` (32 random bytes).

### Sign-in

The app keeps its loopback PKCE flow (`REDIRECT_PORTS` 53682..=53691); only the server it talks to changes.

1. The app opens `GET /auth/start?redirect_uri=http://127.0.0.1:<port>/callback&code_challenge=…&state=…`.
2. The Worker checks that `redirect_uri` is a loopback URI on an allowed port. It then shows a small chooser page with two buttons. The page is in English or Spanish, picked from `Accept-Language`.

   ```
   ┌──────────────────────────────┐
   │  Sign in to Nexum            │
   │  [  Continue with GitHub  ]  │
   │  [  Continue with Google  ]  │
   └──────────────────────────────┘
   ```

3. The chosen button goes to GitHub (no scopes) or Google (`openid` scope only). The OAuth `state` sent to the provider is the app's request (redirect URI, challenge, app state, expiry) signed with `SESSION_SECRET`, so the Worker stores nothing during sign-in.
4. On `/auth/callback/github` or `/auth/callback/google`, the Worker swaps the provider's code for the user id:
   - GitHub: `GET /user` → `id`.
   - Google: the `id_token`'s `sub`, taken from the token response over TLS.

   The user is `sub = "github:<id>"` or `"google:<sub>"`. The Worker then redirects to the app's loopback with a Nexum `code`. That code is a signed blob of `{sub, code_challenge, redirect_uri, exp: 60 s}`.
5. The app calls `POST /auth/token`:
   - `grant_type=authorization_code` with the code and the PKCE verifier. The Worker checks the signature, expiry, redirect URI and `S256(verifier) == challenge`.
   - `grant_type=refresh_token`.

   Either one returns `{access_token, refresh_token, expires_in}`.
6. **Access token:** an HS256 JWT `{sub, iat, exp: 10 min}` signed with `SESSION_SECRET`. HMAC rather than ES256 because only the Worker ever verifies it (engineer's call).
7. **Refresh token:** `<sub>.<32 random bytes>`. The user's Durable Object stores its SHA-256 hash and rotates it on each use. It lasts 60 days from last use. Each sign-in starts a chain; a reused old token revokes that chain only, so other devices stay signed in. `POST /auth/revoke` deletes it (sign-out).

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

- `sync.toml` becomes one public line, `sync_url = "https://nexum-sync.….workers.dev"`, and `SyncConfig` has one field.
- `auth.rs`:
  - The Clerk URLs become `/auth/start` and `/auth/token`.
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

- **Worker:** Vitest with `@cloudflare/vitest-pool-workers`. The 73 pgTAP assertions are ported to `UserSync` tests, plus tests for sign-in (state and code signatures, PKCE, redirect checks, refresh rotation and reuse) and the ping socket.
- **Rust:** unit tests against local TCP stand-ins, as today.
- **Live:** `sync_contract.rs` gains an `#[ignore]` run against `wrangler dev`. The spike signs in for real against the deployed Worker.
- **CI:** a `worker` job on GitHub Actions (bun install, typecheck, lint, Vitest).

### Owner steps (Claude can't do these)

1. Run `bun x wrangler login`.
2. Create the GitHub OAuth App (callback `https://<worker>/auth/callback/github`) and the Google OAuth client (Web app, same path with `/google`; consent screen in production, `openid` only).
3. Run `wrangler secret put` for the three secrets.

Claude deploys with `wrangler deploy` once the owner has logged in.

## Left to the builder

- The exact SQLite DDL and index choices inside the object.
- The chooser page markup (plain HTML, no framework).
- The Worker's ESLint/Prettier setup, matching the repo's.
- Docs: `DESIGN.md`, `SPIKES.md`, README sync section.
