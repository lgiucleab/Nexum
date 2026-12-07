# Cloudflare Sync Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Supabase and Clerk with one Cloudflare Worker (Better Auth sign-in, per-user SQLite Durable Object for sync storage, WebSocket pings) on the free plan, and point the Rust client at it.

**Architecture:**

- **Server:**
  - `worker/` is one Worker. Better Auth (D1 `AUTH_DB`) handles GitHub/Google sign-in and acts as the OAuth 2.1 provider for the desktop app.
  - `/v1/<fn>` checks the JWT against the Worker's own JWKS, then forwards to the `UserSync` Durable Object named by `sub`.
  - That object ports every `0002_sync.sql` function and holds the hibernated ping sockets.
- **Client:** the Rust `SyncTransport` trait and engine are untouched. Auth, transport and realtime are rewritten against the new URLs.

**Tech Stack:** TypeScript, Wrangler, `better-auth` (pinned), `jose`, Vitest + `@cloudflare/vitest-pool-workers`, bun; Rust (reqwest, tokio-tungstenite).

**Spec:** `docs/superpowers/specs/2026-12-07-cloudflare-sync-design.md`

## Global Constraints

- Free plan only: no paid binding, no setting that bills. Limits: 100k Worker requests/day, 10 ms CPU/request, DO 100k rows written/day, 5 GB storage.
- Server contract unchanged: same JSON argument names and replies as the `sync_*` functions in `supabase/migrations/0002_sync.sql`. Statuses: 400 Invalid, 401 Unauthorized, 409 Conflict, 410 Wiped.
- `PUSH_MAX` 200, `PULL_MAX` 500, storage cap 100 MB of sealed bytes per user.
- `REDIRECT_PORTS` 53682..=53691; redirect URI `http://127.0.0.1:<port>/callback`.
- Secrets (`BETTER_AUTH_SECRET`, `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_SECRET`) are never in the repo, chat, logs or `sync.toml`. The owner sets them with `wrangler secret put`.
- Never log tokens or user ids.
- CLAUDE.md:
  - a header comment in every file, doc comments on every function;
  - English only;
  - en/es for every user-visible string (the chooser page too);
  - Conventional Commits ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`;
  - `bun`, not npm.
- Better Auth: pin one version in `worker/package.json` and follow that version's docs for endpoint paths and plugin options (paths below assume the default `/api/auth` base).

## Review Focus

1. **Free daily limit used up:** Cloudflare answers 429/5xx. The client must map it to `SyncError::Server` and retry later, never treat it as Unauthorized (which signs out) or Wiped. Test in Task 5.
2. **Access token expiring while a ping socket is open:** the server closes the socket, and the client reconnects with a fresh token without losing pings. Tests in Tasks 3 and 6.
3. **Sign-in with a `redirect_uri` that isn't loopback, or on a port outside 53682–53691:** refused before any provider redirect. Test in Task 4.
4. **Two devices pushing to the same user at once:** each object method runs in one `transactionSync` with no `await` inside, so writes never interleave. Test in Task 1 (`Promise.all` of two pushes keeps seq order and both accepted lists).
5. **Push that would pass the 100 MB cap:** 400 `storage quota`, and nothing from that push is written. Test in Task 1.

---

### Task 1: Worker scaffold and `UserSync` records core

**Files:**

- Create: `worker/package.json`, `worker/tsconfig.json`, `worker/wrangler.toml`, `worker/vitest.config.ts`, `worker/src/index.ts`, `worker/src/user.ts`, `worker/src/errors.ts`, `worker/test/records.test.ts`
- Modify: `.github/workflows/ci.yml` (new `worker` job), root `eslint`/`prettier` config if it doesn't already cover `worker/`
- Reference (read-only): `supabase/migrations/0002_sync.sql`, `supabase/tests/sync_test.sql`

**Interfaces:**

- Produces:
  - `class UserSync extends DurableObject`, with `call(fn: string, args: unknown): Promise<Response>`. It dispatches to one method per function name, without the `sync_` prefix: `push`, `pull`, `rotate`, `state`, `wipe`.
  - `class HttpError extends Error { status: 400 | 409 | 410 }` in `errors.ts`. `call` turns it into `Response.json({ message }, { status })`.
  - `wrangler.toml`: binding `USER` → `UserSync`, migration tag `v1` with `new_sqlite_classes = ["UserSync"]`, name `nexum-sync`, `compatibility_date` = today.
  - For this task only, `index.ts` exports a `fetch` that returns 404 for everything. Task 4 adds routing.

- [ ] **Step 1: Scaffold.** `bun init` inside `worker/`. Add `wrangler`, `vitest`, `@cloudflare/vitest-pool-workers` and `typescript` as dev deps. Scripts: `test` (`vitest run`), `typecheck` (`tsc --noEmit`), `dev` (`wrangler dev`), `deploy` (`wrangler deploy`). Check: `cd worker && bun run typecheck` → no errors.
- [ ] **Step 2: Write the failing tests** in `worker/test/records.test.ts`. Port the pgTAP scenarios for push, pull, rotate, state and wipe from `sync_test.sql`, keeping the scenario names as `it(...)` titles: `old_epoch_write_refused`, `deleted_id_cannot_return`, `older_updated_at_is_noop`, `same_updated_at_is_idempotent`, and the pull, rotate, wipe and generation ones. Use `runInDurableObject` / `env.USER.get(env.USER.idFromName("u1"))`, one name per scenario. Add:

```ts
it("push over 200 records is 400", async () => {
  const r = await stub.call("push", { generation: 0, records: Array(201).fill(rec(1)) });
  expect(r.status).toBe(400);
});
it("push past the 100 MB cap is 400 storage quota and writes nothing", async () => {
  // seed stored bytes near the cap via a test-only helper, then push 1 more record
  expect(r.status).toBe(400);
  expect((await r.json()).message).toBe("storage quota");
  expect((await (await stub.call("pull", { after: 0, lim: 500 })).json()).records).toHaveLength(seededCount);
});
it("two concurrent pushes both land in seq order", async () => {
  const [a, b] = await Promise.all([stub.call("push", p1), stub.call("push", p2)]);
  // both accepted lists non-empty; pull returns all ids with strictly increasing cursor
});
it("stale generation is 410", ...); // after wipe, push with generation 0 → 410
```

- [ ] **Step 3: Run** `cd worker && bun run test` → FAIL (`call` not defined).
- [ ] **Step 4: Implement `UserSync`.**
  - **Tables**, created in the constructor through `ctx.blockConcurrencyWhile` + `CREATE TABLE IF NOT EXISTS`:
    - `state(generation, current_epoch)`, with one row;
    - `records(id TEXT PK, epoch, updated_at, deleted, sealed BLOB, seq INTEGER UNIQUE)`;
    - `trust`, `devices`, `device_keys`, `recovery`, `refresh_meta`, mirroring the SQL minus `user_id`.
  - **seq:** a counter in `state`, the replacement for `records_seq`.
  - **Each method** runs inside `ctx.storage.transactionSync(() => …)` with no `await`, and ports its SQL function's checks and messages word for word.
  - **sealed:** base64 in and out (one line, no wrapping).
  - **Storage cap:** checked by summing `length(sealed)` plus the incoming bytes before any write; past `100 * 1024 * 1024` it throws `HttpError(400, "storage quota")`.
  - **`push` reply:** `{ now: Date.now(), accepted: string[] }`.
- [ ] **Step 5: Run** `bun run test` → PASS.
- [ ] **Step 6: CI.** Add a `worker` job to `ci.yml`: ubuntu, `oven-sh/setup-bun@v2`, `bun install --frozen-lockfile` and `bun run typecheck && bun run test` in `worker/`. Make sure root `bun run lint` covers `worker/src` (header comments, Prettier).
- [ ] **Step 7: Commit** `feat(worker): per-user sync storage in a Durable Object`.

### Task 2: Trust list, pairing, devices, handouts, recovery

**Files:**

- Modify: `worker/src/user.ts`
- Create: `worker/test/devices.test.ts`

**Interfaces:**

- Consumes: `UserSync.call`, `HttpError` (Task 1).
- Produces: `call` also dispatches `trust_get`, `trust_put`, `device_request`, `device_answer`, `device_reveal`, `device_approve`, `device_reject`, `device_remove`, `devices`, `handouts`, `recovery_get`, `recovery_put`. Argument names are as sent by `transport.rs`:
  - `{expected_version, list}`
  - `{device, commitment}`
  - `{request, approver, nonce}`
  - `{request, nonce}`
  - `{request, handouts}`
  - `{request}`
  - `{device}`
  - `{public_key}`

- [ ] **Step 1: Write the failing tests.** Port every remaining pgTAP scenario (trust compare-and-swap and "must grow", pairing state machine pending → answered → revealed → approved, reject, remove, "recovery entry cannot be removed", handouts per device and epoch). Keep the same names and messages, e.g. `expect(msg).toBe("trust list is at version 3")`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** each method in `user.ts`, porting the SQL function of the same name.
- [ ] **Step 4: Run** → PASS. The ported scenario count equals the 73 pgTAP assertions, minus the ones that only check Postgres privileges and Realtime publication. List the dropped ones in a comment at the top of the test file.
- [ ] **Step 5: Commit** `feat(worker): trust list, pairing and recovery`.

### Task 3: Live pings in the Durable Object

**Files:**

- Modify: `worker/src/user.ts`
- Create: `worker/test/live.test.ts`

**Interfaces:**

- Produces:
  - `UserSync.fetch(req)` accepts a WebSocket upgrade on any path, carrying header `x-token-exp: <unix s>`, which Task 4 sets after verifying the JWT.
  - It calls `ctx.acceptWebSocket(server)` and stores `{exp}` with `serializeAttachment`.
  - In the constructor: `ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"))`.
  - `private ping(): void` sends `"pull"` to `ctx.getWebSockets()`. It runs after a successful `push`, `rotate`, `wipe`, `trust_put` and every `device_*` write.
  - `webSocketMessage(ws)`: if `Date.now()/1000 > exp`, close with code 4001 `"token expired"`.

- [ ] **Step 1: Failing tests:**
  - a connected socket receives `"pull"` after a push from another call;
  - `"ping"` gets `"pong"`;
  - a socket with `exp` in the past is closed with 4001 on its next message;
  - a read call (`pull`) sends no ping.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(worker): hibernated ping sockets`.

### Task 4: Better Auth, chooser page, and the `/v1` routes

**Files:**

- Create: `worker/src/auth.ts`, `worker/src/login.ts`, `worker/src/verify.ts`, `worker/migrations/0001_better_auth.sql`, `worker/test/auth.test.ts`
- Modify: `worker/src/index.ts`, `worker/wrangler.toml` (D1 binding `AUTH_DB`, `database_name = "nexum-auth"`, vars `GITHUB_CLIENT_ID`, `GOOGLE_CLIENT_ID`, `NEXUM_CLIENT_ID`), `worker/package.json` (`better-auth`, `jose`)

**Interfaces:**

- Consumes: `UserSync.call`, `UserSync.fetch` (Tasks 1–3).
- Produces:
  - `makeAuth(env: Env): ReturnType<typeof betterAuth>`. It sets:
    - D1 through Better Auth's D1/Kysely support;
    - `socialProviders.github` and `socialProviders.google`;
    - `emailAndPassword.enabled: false`;
    - plugins `jwt()` and `oauthProvider({ loginPage: "/login", … })`.
  - The Nexum client is a public client with id `env.NEXUM_CLIENT_ID`, `token_endpoint_auth_method: "none"`, PKCE required, scopes `openid email offline_access`, and redirect URIs `http://127.0.0.1:${p}/callback` for p in 53682..53691. It is registered through the pinned version's static/trusted-client option, or, if there is none, through a row in `0001_better_auth.sql`.
  - `verifyAccess(token: string, jwks: JWTVerifyGetKey, issuer: string, audience: string): Promise<{ sub: string; exp: number }>`. It throws `HttpError(401)`-equivalent on failure. The JWKS comes from a module-scope `createLocalJWKSet` cache filled from Better Auth's JWKS on first use, so `/v1` calls never touch D1 after the first.
  - `loginPage(lang: "en" | "es"): Response` returns plain HTML with two buttons. Each calls `POST /api/auth/sign-in/social` with `{ provider, callbackURL: <the current authorize URL> }`.
    - en copy: "Sign in to Nexum", "Continue with GitHub", "Continue with Google".
    - es copy: "Inicia sesión en Nexum", "Continuar con GitHub", "Continuar con Google".
    - `lang` comes from `Accept-Language`; the default is `en`.
  - Routes in `index.ts`:
    - `/api/auth/*` goes to `auth.handler`.
    - `GET /login` serves the chooser page.
    - `POST /v1/:fn` verifies the token, then `env.USER.get(env.USER.idFromName(sub)).call(fn, await req.json())`.
    - `GET /v1/live` verifies the token and forwards to the stub's `fetch` with `x-token-exp`.
    - An unknown `fn` gets 404; a missing or bad token gets 401 with `{message:"unauthorized"}`.

- [ ] **Step 1: Generate the schema.** Run the pinned Better Auth CLI to write `worker/migrations/0001_better_auth.sql` for the plugins above. Check: the file creates user, session, account, verification, jwks and OAuth client tables.
- [ ] **Step 2: Failing tests** in `auth.test.ts`:
  - `/v1/push` with no token → 401;
  - with a token signed by a test key that isn't in the JWKS → 401;
  - with a valid test token (sign with a test key and inject the matching JWKS) → the reply from the DO named by its `sub`;
  - two subs get separate data;
  - expired token → 401;
  - authorize with `redirect_uri=http://evil.example/callback` → 400 and no redirect to GitHub;
  - authorize with port 53692 → 400;
  - `GET /login` with `Accept-Language: es-ES` contains "Continuar con GitHub";
  - unknown fn → 404.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS, and `bun run typecheck` is clean.
- [ ] **Step 6: CPU check.** `wrangler dev` with a seeded session, then 50 `/v1/pull` calls. Check: the console's CPU time per request stays under 10 ms. Note the number in the commit message.
- [ ] **Step 7: Commit** `feat(worker): Better Auth sign-in and authenticated sync routes`.

### Task 5: Rust client: config, auth and transport

**Files:**

- Modify:
  - `src-tauri/sync.toml`: `sync_url = ""`, `client_id = ""`. Filled in Task 8; empty means not configured.
  - `src-tauri/src/sync/transport.rs`, `src-tauri/src/sync/auth.rs`, `src-tauri/src/sync/commands.rs`, `src-tauri/src/sync/mod.rs` (doc comments)
  - `src-tauri/tests/sync_auth.rs`, `src-tauri/tests/sync_contract.rs`
- Test: the unit tests inside `transport.rs`, plus `tests/sync_auth.rs`

**Interfaces:**

- Produces:
  - `SyncConfig { sync_url: String, client_id: String }`; `parse` reads those two keys and returns `NotConfigured` if either is empty.
  - `AppAuth` (renamed from `ClerkAuth`) keeps its public API: `new`, `config`, `exchange`, `status`, `sign_out`, `impl TokenSource`.
    - `sign_in_url` → `{sync_url}/api/auth/oauth2/authorize`, scope `openid email offline_access`.
    - Token calls → `/api/auth/oauth2/token`; userinfo → `/api/auth/oauth2/userinfo` (email only).
    - `sign_out` POSTs the refresh token to `/api/auth/oauth2/revoke`. It ignores network errors but always deletes locally.
    - The token row is renamed `session_tokens`.
    - `Tokens.sync_flag` and `allowed()` are deleted; `AuthStatus.enabled` = `signed_in`.
  - `CloudflareTransport::new(cfg, token)` replaces `SupabaseTransport`. `call(f, args)` POSTs `{sync_url}/v1/{f}`, where `f` has no `sync_` prefix, with a bearer token and no `apikey`. Error mapping stays the same, and 429 → `SyncError::Server`.
  - `SupabaseToken` and its two tests are deleted.
  - `SyncParts` loses the `tokens` field; transport and realtime take `auth.clone()`.

- [ ] **Step 1: Failing tests.**
  - `transport.rs`:
    - `posts_to_v1_without_prefix` (fake TCP server records path `/v1/push` and no `apikey` header);
    - `status_429_is_server_not_unauthorized`;
    - `status_410_is_wiped`.
  - `tests/sync_auth.rs`:
    - point the fake at the new paths;
    - replace the `sync` flag test with `sign_out_revokes_then_forgets` (the fake counts revoke calls, and the token is gone even when revoke returns 500);
    - `config_needs_both_keys`.
- [ ] **Step 2: Run** `cd src-tauri && cargo test sync` → FAIL.
- [ ] **Step 3: Implement** the renames and URLs above. Then `grep -rn "Clerk\|clerk\|Supabase\|supabase" src-tauri/src` → only doc text left for Task 7.
- [ ] **Step 4: Run** `cargo test` and `cargo clippy --all-targets -- -D warnings` → PASS, clean. `bun run test` → PASS (the frontend still reads `enabled`).
- [ ] **Step 5: Commit** `feat(sync): talk to the Cloudflare Worker with Better Auth tokens`.

### Task 6: Rust realtime: plain WebSocket

**Files:**

- Modify: `src-tauri/src/sync/realtime.rs` (and its tests)

**Interfaces:**

- Consumes: `SyncConfig.sync_url`, `TokenSource` (Task 5).
- Produces: `realtime(cfg: &SyncConfig, tokens: Arc<dyn TokenSource>) -> mpsc::Receiver<()>` keeps its signature.
  - `socket_url(cfg)` = `sync_url` with `https`→`wss` (and `http`→`ws`) + `/v1/live`.
  - The handshake carries `Authorization: Bearer <token>`.
  - It sends `"ping"` every 30 s. An incoming `"pull"` → `tx.send(())`.
  - It reconnects with a fresh token before `exp` (keep `refresh_deadline`) and after close code 4001.
  - Phoenix framing (`join_message`, `heartbeat_message`, `access_token_message`, topic parsing) is deleted.

- [ ] **Step 1: Failing tests:**
  - `url_is_wss_v1_live`;
  - `local_server_pull_reaches_the_channel` (local tungstenite server checks the bearer header, sends `"pull"`);
  - `close_4001_reconnects_with_new_token` (the server closes once, the second handshake carries the second token).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `cargo test realtime` → PASS.
- [ ] **Step 5: Commit** `feat(sync): plain WebSocket pings from the Worker`.

### Task 7: Remove Supabase and Clerk, live tests, docs

**Files:**

- Delete: `supabase/` (migration, pgTAP tests, `functions/sync-token`)
- Modify:
  - `.gitignore`: drop the two Supabase lines.
  - `src-tauri/tests/spike_sync_auth.rs`: sign in against `NEXUM_SYNC_TEST_URL` + `NEXUM_SYNC_TEST_CLIENT_ID`. Print only claim names and `iss`/`aud`, never `sub`.
  - `src-tauri/tests/sync_contract.rs`: the live test uses `CloudflareTransport` and `NEXUM_SYNC_TEST_URL` / `NEXUM_SYNC_TEST_TOKEN`. It can run against `wrangler dev` or the deployed Worker.
  - `docs/DESIGN.md`, `docs/SPIKES.md` (record the Clerk/Supabase spike outcome and why we moved), `docs/superpowers/specs/2026-12-06-sync-design.md` (a one-line "superseded by" note at the top of the Supabase and sign-in sections), README / README.es sync sections if present.

- [ ] **Step 1: Delete and edit** the files above. Check: `grep -rni "clerk\|supabase" --exclude-dir=node_modules --exclude-dir=target . | grep -v "docs/SPIKES.md\|2026-12-06-sync-design.md\|docs/superpowers/plans"` → empty.
- [ ] **Step 2: Run** `bun run lint && bun run test`, `cargo test`, `cargo clippy --all-targets -- -D warnings`, `cd worker && bun run test` → all pass.
- [ ] **Step 3: Live contract against local Worker.** Run `wrangler dev` (local D1 and DO), then mint a test token with a dev-only script `worker/scripts/dev-token.ts`. It signs with the local JWKS and prints the token to stdout only. Then: `NEXUM_SYNC_TEST_URL=http://127.0.0.1:8787 NEXUM_SYNC_TEST_TOKEN=… cargo test --test sync_contract -- --ignored`. Expected: PASS.
- [ ] **Step 4: Commit** `chore(sync): remove Supabase and Clerk`.

### Task 8: Deploy (needs the owner)

- [ ] **Step 1: Owner** runs `cd worker && bun x wrangler login`, then `bun x wrangler d1 create nexum-auth` (Claude pastes the returned `database_id` into `wrangler.toml`; it's public).
- [ ] **Step 2: Owner** creates the GitHub OAuth App (callback `https://nexum-sync.<subdomain>.workers.dev/api/auth/callback/github`) and the Google OAuth client (Web app, `…/api/auth/callback/google`, consent screen published, scope `openid email`). They put the client ids in `wrangler.toml` vars, and run `wrangler secret put` for `BETTER_AUTH_SECRET` (`openssl rand -base64 32`), `GITHUB_CLIENT_SECRET` and `GOOGLE_CLIENT_SECRET` in their own terminal.
- [ ] **Step 3: Claude** runs `bun x wrangler d1 migrations apply nexum-auth --remote` and `bun x wrangler deploy`. It fills `src-tauri/sync.toml` with `sync_url` and `client_id`.
- [ ] **Step 4: Live checks.**
  - Run the spike (`cargo test --test spike_sync_auth -- --ignored`): browser sign-in with GitHub, then Google.
  - Run the live contract test against the deployed URL.
  - Run the app: sign in, set up, push, and see a ping arrive on a second app instance.
- [ ] **Step 5: Commit** `chore(sync): point the app at the deployed Worker`. Then tell the owner the Supabase project and Clerk app can be deleted (their action).
