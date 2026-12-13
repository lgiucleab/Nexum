# First-launch sign-in Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Nexum user signs in with GitHub or Google on first launch. Sync setup after sign-in can be skipped with "Not now". Settings can delete the account, and a privacy policy is served by the sync server.

**Architecture:**

- **The gate:** a local check in `App` on the stored sign-in state (`sync_status`, answered without the network).
- **Sign-in:** the existing PKCE flow in the system browser, with a `provider` hint and `prompt=login`.
- **The worker:** gains `/privacy`, an auto-starting `/login?provider=`, and `POST /v1/account_delete`, which leaves a tombstone in the user's Durable Object.
- **The Rust side:** ties the device's sync keys to the account `sub`, and forgets local sync state when the account is deleted or changes.

**Tech Stack:** Tauri 2 (Rust, tokio), React 19 + TypeScript + Zustand + react-i18next, Vitest, Cloudflare Worker (Better Auth 1.7.30, D1, Durable Objects, `@cloudflare/vitest-plugin`).

**Spec:** `docs/superpowers/specs/2026-12-11-first-launch-sign-in-design.md`

## Global Constraints

- CLAUDE.md rules 1 to 6. No code opens, stats or parses a CLI credential file or keychain entry; `src-tauri/tests/guard_credentials.rs` must stay green.
- Every UI string goes in `src/i18n/en.json` and `src/i18n/es.json`. The repository is in English, except `src/i18n/es.json`, `README.es.md` and the new `docs/PRIVACY.es.md`.
- No new dependencies in the app, the Rust crate or the worker.
- Header comment in every new file. Doc comments on every new function, struct, component and hook.
- Copy is fixed by the spec:
  - headline: "Every agent, one place";
  - tagline: "Your AI coding CLIs, side by side, on every computer";
  - buttons: "Continue with GitHub", "Continue with Google";
  - legal line: "Sign-in finishes in your browser. By continuing you accept Nexum's Privacy Policy.";
  - footer: "Your Claude Code, Codex, Gemini and OpenCode logins stay on this computer and never sync.";
  - waiting: "Finish signing in in your browser" / "We opened a page for {{provider}}. Come back here when it says you're done." / "Cancel";
  - delete: "Delete account", "Delete your Nexum account?", type `delete` to confirm.
- Headline and tagline use `font-family: ui-serif, "New York", Georgia, serif`. No font file is added.
- `provider` accepts only `github` or `google`, everywhere.
- Deleted-account refusal is HTTP **401** with body `{"message":"account deleted"}`, because 410 already means "wiped".
- Conventional Commits; no attribution lines.

## Review Focus

1. **Offline start while signed in and not set up ("Not now"):** the app must open the work area, never the sign-in screen or an error. Pinned in Task 5 (`status_without_server_is_local`) and Task 6 (`gate shows the app when signed in`).
2. **A second computer after the account is deleted elsewhere:** its next call returns 401 "account deleted". It must sign out, forget keys and show the sign-in screen, and must not loop or show a raw error. Pinned in Task 5 (`account_deleted_forgets_locally`) and Task 6 (`gate returns after sign-out`).
3. **Sign in with a different account on a computer that had sync keys:** the old keys must never seal a record for the new account. Pinned in Task 5 (`new_account_drops_old_keys`).
4. **Cancel, then a late browser callback:** it must not sign in. Pinned in Task 4 (`cancelled_sign_in_ignores_late_code`).
5. **A deleted account's still-valid access token** (up to 600 s) pushing records or opening `/v1/live`: it must be refused. Pinned in Task 3 (`tombstone refuses push and live`).

---

### Task 1: Privacy policy and `/privacy`

**Files:**

- Create: `docs/PRIVACY.md`, `docs/PRIVACY.es.md`, `worker/src/privacy.ts` (generated), `worker/scripts/privacy.ts`
- Modify: `worker/src/index.ts`, `worker/src/pages.ts` (login page link), `CLAUDE.md` (rule 6 lists `docs/PRIVACY.es.md`), `worker/package.json` (script `privacy`)
- Test: `worker/test/pages.test.ts`

**Interfaces:**

- Produces: `GET /privacy` → `text/html` in the reader's language, picked with `pickLang`. Also `privacyPage(lang: Lang): Response` in `pages.ts`.

- [ ] **Step 1: Write the failing tests** in `worker/test/pages.test.ts`:
  - `"privacy page is served in English by default"`: `GET /privacy` → 200, `content-type` text/html, body contains `<html lang="en">` and "Delete account".
  - `"privacy page speaks Spanish when asked"`: `accept-language: es` → body contains `lang="es"` and "Eliminar cuenta".
  - `"login page links the privacy policy"`: `/login?sig=x` contains `href="/privacy"`.
- [ ] **Step 2: Run** `cd worker && bunx vitest run test/pages.test.ts`. Expected: the 3 new tests FAIL (404 / missing link).
- [ ] **Step 3: Write the policy.** `docs/PRIVACY.md` covers the sections the spec lists in §5, including the tombstone sentence. Mark it "Draft: checked by the owner before publishing; not legal advice" in an HTML comment at the top. `docs/PRIVACY.es.md` is the faithful Spanish version.
- [ ] **Step 4: Add `worker/scripts/privacy.ts`.** It reads both Markdown files and writes `worker/src/privacy.ts` exporting `PRIVACY_HTML: Record<Lang, string>`. The Markdown is converted by a minimal converter in the script: headings, paragraphs, `-` lists, `**bold**`, links, everything else HTML-escaped. Also add `"privacy": "bun scripts/privacy.ts"` to `package.json`. The generated file has a header saying it is generated and must not be edited.
- [ ] **Step 5: Implement `privacyPage(lang)`** in `pages.ts`, using the existing `page()` with an empty script. Route `GET /privacy` in `index.ts`. Add a "Privacy Policy" link (`/privacy`) under the login page's buttons, in the page's `TEXT` for en and es.
- [ ] **Step 6: Run** `bun run privacy && bunx vitest run`. Expected: all worker tests PASS.
- [ ] **Step 7: Commit:** `git add docs/PRIVACY.md docs/PRIVACY.es.md CLAUDE.md worker && git commit -m "feat(worker): privacy policy page"`

### Task 2: `/login?provider=` starts that provider

**Files:**

- Modify: `worker/src/pages.ts`
- Test: `worker/test/pages.test.ts`, `worker/test/auth.test.ts`

**Interfaces:**

- Consumes: the authorize query that Better Auth passes to `/login`, as checked in `signParams` of `better-auth` 1.7.30.
- Produces: `/login` auto-posts `/api/auth/sign-in/social` with `{ provider }` when `provider` is `github` or `google`.

- [ ] **Step 1: Write the failing tests:**
  - `auth.test.ts` `"authorize keeps the provider hint for the login page"`: authorize with `&provider=github&prompt=login` → 302 to `/login`, and the location's `provider` is `github`.
  - `pages.test.ts` `"login page auto-starts a known provider"`: the script contains the auto-start branch, and the body has the `#opening` element.
  - `pages.test.ts` `"login page ignores an unknown provider"`: the page renders unchanged, and the script refuses values other than github/google (check the literal allow-list in the script).
- [ ] **Step 2: Run** `cd worker && bunx vitest run`. Expected: the pages tests FAIL. The auth test may already PASS; it pins the library behaviour this task depends on, so keep it.
- [ ] **Step 3: Implement.** In `loginPage`'s script, read `new URLSearchParams(location.search).get("provider")`. If it is in `["github","google"]`, show `#opening` ("Opening GitHub…" / "Opening Google…", with en and es text in `TEXT`) and call `post("/api/auth/sign-in/social", { provider })`. Both buttons stay visible.
- [ ] **Step 4: Run** `bunx vitest run`. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -am "feat(worker): login page starts the provider the app picked"`

### Task 3: `POST /v1/account_delete` with a tombstone

**Files:**

- Modify: `worker/src/index.ts`, `worker/src/user.ts`
- Test: `worker/test/account.test.ts` (new)

**Interfaces:**

- Produces:
  - `POST /v1/account_delete` (bearer) → 204;
  - `UserSync.erase(): Promise<void>`: deletes all rows, inserts the tombstone and closes live sockets;
  - every later `UserSync.call`, `fetch` (live) and `erase` on a tombstoned object → `HttpError(401, "account deleted")`.

- [ ] **Step 1: Write the failing tests** in `account.test.ts`. Use the token helper from `auth.test.ts`, moved to `test/helpers.ts` if it isn't shared yet:
  - `"account_delete removes the caller's data and auth rows"`: push one record; `account_delete` → 204; D1 has no `user`, `account`, `session`, `oauthAccessToken`, `oauthRefreshToken` or `oauthConsent` rows for that user id.
  - `"tombstone refuses push and live"`: the same still-valid access token, sent to `/v1/push`, gets 401 `{"message":"account deleted"}`; `/v1/live` with Upgrade gets 401.
  - `"account_delete leaves other users alone"`: a second user's record is still pulled.
  - `"refresh fails after deletion"`: the refresh-token grant returns 4xx.
- [ ] **Step 2: Run** `cd worker && bunx vitest run test/account.test.ts`. Expected: FAIL (404).
- [ ] **Step 3: Implement.**
  - **In `user.ts`:** a `tombstone(deleted_at INTEGER)` table in `SCHEMA`, and `erase()`, which drops every data table's rows, inserts the tombstone, and closes accepted WebSockets with code 4401.
  - **The check:** `call` and `fetch` first check the tombstone and throw `HttpError(401, "account deleted")`.
  - **In `index.ts`:** `POST /v1/account_delete` is handled before the generic `/v1/<fn>` route. Get `sub` from `caller`, then `await stubFor(env, sub).erase()`, then one D1 `batch` deleting from `oauthAccessToken`, `oauthRefreshToken`, `oauthConsent`, `session` and `account` `WHERE "userId" = ?`, then `user WHERE id = ?`. Return 204.
  - **Column names:** confirm the D1 column names against `migrations/0001_better_auth.sql`.
- [ ] **Step 4: Run** `bunx vitest run`. Expected: all PASS.
- [ ] **Step 5: Commit:** `git commit -am "feat(worker): delete an account, keeping a tombstone that refuses old tokens"`

### Task 4: Provider hint, `prompt=login` and a real Cancel (Rust)

**Files:**

- Modify: `src-tauri/src/sync/auth.rs`, `src-tauri/src/sync/commands.rs`, `src-tauri/src/sync/mod.rs`, `src-tauri/src/lib.rs`, `src-tauri/tests/spike_sync_auth.rs` (new `sign_in_url` argument)
- Test: `src-tauri/tests/sync_auth.rs`

**Interfaces:**

- Produces:
  - `pub fn sign_in_url(cfg: &SyncConfig, challenge: &str, state: &str, port: u16, provider: Option<Provider>) -> Url`;
  - `pub enum Provider { Github, Google }`, deserialized from `"github"` and `"google"`, with `as_str()`;
  - `sync_sign_in(app, state, provider: Option<Provider>, approved_text, close_text, refused_text, retry_text)`;
  - a new command `sync_sign_in_cancel()`;
  - `SyncError::Cancelled`, with error code `sync.cancelled`.

- [ ] **Step 1: Write the failing tests** in `sync_auth.rs`:
  - `sign_in_url_with_provider_adds_hint_and_prompt_login`: `provider=github` and `prompt=login` are present.
  - `sign_in_url_without_provider_has_neither`: neither is present.
  - `cancelled_sign_in_ignores_late_code`: start `listen_once`, cancel through the new `SignInGuard`, then send the callback. The exchange closure is never called and the result is `Cancelled`. Factor the wait into `pub async fn await_callback(rx, cancel: oneshot::Receiver<()>) -> Result<(Callback, Answer), SyncError>` so it can be tested without Tauri.
- [ ] **Step 2: Run** `cd src-tauri && cargo test --test sync_auth`. Expected: compile errors or FAIL.
- [ ] **Step 3: Implement.** In `sync_sign_in`, store a `oneshot::Sender<()>` in `SyncParts.sign_in_cancel: Mutex<Option<Sender<()>>>`, and wait with `await_callback`. `sync_sign_in_cancel` takes and fires it. Register the command in `lib.rs`. Map `Cancelled` to its error code where the other `SyncError` codes are mapped.
- [ ] **Step 4: Run** `cargo test --test sync_auth && cargo clippy --all-targets -- -D warnings`. Expected: PASS, no warnings.
- [ ] **Step 5: Commit:** `git commit -am "feat(sync): sign in with a chosen provider, prompt=login, and a real cancel"`

### Task 5: Account-bound keys, offline status, account deletion (Rust)

**Files:**

- Modify: `src-tauri/src/sync/auth.rs` (`Tokens.sub: Option<String>` with `#[serde(default)]`, read from userinfo), `src-tauri/src/sync/devices.rs` (`forget` becomes `pub(crate)`), `src-tauri/src/sync/transport.rs` (401 with body message `account deleted` → `SyncError::AccountDeleted`; add `account_delete()`), `src-tauri/src/sync/mod.rs`, `src-tauri/src/sync/commands.rs`, `src-tauri/src/sync/engine.rs` (on `AccountDeleted`, emit the sink event and stop), `src-tauri/src/sync/fake_server.rs` (`account_delete` and tombstone parity), `src-tauri/src/lib.rs`
- Test: `src-tauri/tests/sync_devices.rs`, `src-tauri/tests/sync_auth.rs`, and transport unit tests in `transport.rs`

**Interfaces:**

- Consumes: Task 3's route and its 401 body; Task 4's `sync_sign_in`.
- Produces:
  - `sync_status`: when the server can't be reached, `account_has_data` is `None`;
  - a new command `sync_delete_account()`. It forgets the phone relay channel (best effort; reuse the phone-disable path), calls `transport.account_delete()`, then does the local forget (tokens, synced profile, `devices.forget()`, `sync_state` key `account`). On a server error nothing local changes;
  - `pub(crate) fn bind_account(db, sub) -> Result<bool, SyncError>`: stores `sync_state.account = sub` and returns `true` when it differed from a stored one. `sync_sign_in` calls it after the exchange and runs `forget()` when it returns `true`;
  - `SyncError::AccountDeleted`, with error code `sync.account_deleted`. When any command or the engine meets it, the app does the same local forget and emits the existing "signed out" sink event, so the frontend refreshes.

- [ ] **Step 1: Write the failing tests:**
  - `status_without_server_is_local`: signed in, not set up, transport pointed at a closed port. `sync_status` logic (factor the body into `status_of(parts)`) returns `signed_in: true, account_has_data: None`, not an error.
  - `new_account_drops_old_keys`: with keys set up for sub `a`, `bind_account("b")` → `true`, and after the caller's forget the keys and outbox are empty. `bind_account("b")` again → `false`.
  - `account_deleted_forgets_locally`: the fake server tombstones the user; the next push returns `AccountDeleted`; after handling, there are no tokens, no keys and `sync_state` has no `account`, while project rows remain.
  - `delete_account_failure_changes_nothing`: the server answers 500, and tokens and keys are still there.
  - In `transport.rs`: `status_401_account_deleted_maps_to_account_deleted`, while a plain 401 stays `Unauthorized`.
- [ ] **Step 2: Run** `cd src-tauri && cargo test --test sync_devices --test sync_auth && cargo test --lib sync::transport`. Expected: FAIL.
- [ ] **Step 3: Implement** as described in Interfaces. `trust_get` in `sync_status` becomes `.ok().flatten()`-style best effort, with only network and server errors mapped to `None`; a refusal still errors.
- [ ] **Step 4: Run** `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`. Expected: all PASS, including `guard_credentials`.
- [ ] **Step 5: Commit:** `git commit -am "feat(sync): delete the account, tie sync keys to it, answer status offline"`

### Task 6: The sign-in screen and the gate

**Files:**

- Create: `src/features/signin/SignInScreen.tsx`, `src/features/signin/SignInScreen.test.tsx`
- Modify: `src/App.tsx`, `src/stores/sync.ts` (`signIn(provider?)`, `cancelSignIn()`, `signingIn: "github" | "google" | null`; after a successful sign-in, if the device isn't set up, open the sync dialog), `src/lib/api.ts` (`syncSignIn` gains `provider`; `syncSignInCancel`; `syncDeleteAccount`), `src/i18n/en.json`, `src/i18n/es.json`, `src/App.test.tsx`

**Interfaces:**

- Consumes: Task 4's `sync_sign_in(provider)` and `sync_sign_in_cancel`.
- Produces: `<SignInScreen />`, a full-window component. `App` renders it instead of `Shell` when `status?.configured && !status.signedIn`. While `status === null`, `App` renders nothing, as it does while loading. If the first refresh errors, the app is shown.

- [ ] **Step 1: Write the failing tests:**
  - `App.test.tsx`:
    - `"gate shows the sign-in screen when signed out"`;
    - `"gate shows the app when signed in"`;
    - `"gate shows the app when sync isn't configured"`;
    - `"gate shows nothing until the status is known"`;
    - `"gate returns after sign-out"`.
  - `SignInScreen.test.tsx`:
    - `"GitHub button signs in with github"` (expect `syncSignIn` called with `provider: "github"`), and the same for Google;
    - `"waiting state shows the provider and Cancel cancels"` (expect `syncSignInCancel` to be called, then the buttons return);
    - `"a refused sign-in shows the error above the buttons"`;
    - `"privacy link opens the sync server's /privacy"` (expect `openLink` with `${syncUrl}/privacy`, taking the URL from where the app already reads it).
- [ ] **Step 2: Run** `bunx vitest run src/App.test.tsx src/features/signin`. Expected: FAIL.
- [ ] **Step 3: Implement** to match the mockup `.superpowers/mockups/first-launch.html` with "GitHub + Google only" and "Required" selected:
  - dark and light tokens;
  - the card is `w-[440px] max-w-[calc(100%-32px)]`, so 375-wide windows fit;
  - the headline `h1` is 60px, dropping to 40px under the `sm` breakpoint;
  - real `<button>`s, and a spinner with `aria-label`.
- [ ] **Step 4: Run** `bun run test && bun run lint`. Expected: PASS; the only Prettier warning is the untracked `.claude/launch.json`.
- [ ] **Step 5: Commit:** `git commit -am "feat(signin): required first-launch sign-in with GitHub and Google"`

### Task 7: "Not now" in sync setup

**Files:**

- Modify: `src/features/sync/SyncSettings.tsx` (`SetupFirst`), `src/features/sync/JoinOrRecover.tsx`, `src/i18n/en.json`, `src/i18n/es.json`
- Test: `src/features/sync/sync.test.tsx`

**Interfaces:**

- Consumes: `SyncSettings`'s `onClose`, passed down to `SetupFirst` and `JoinOrRecover` as `onNotNow`.

- [ ] **Step 1: Write the failing tests:**
  - `"Not now on first setup closes without setting up"`: `syncSetup` is not called and `onClose` is called.
  - `"Not now on join closes without requesting"`: `syncJoinRequest` is not called.
  - `"no Not now while the recovery key is shown"`.
- [ ] **Step 2: Run** `bunx vitest run src/features/sync`. Expected: FAIL.
- [ ] **Step 3: Implement.** A ghost **Not now** button goes on the first screen of each flow. The settings page, which has no `onClose`, doesn't show it.
- [ ] **Step 4: Run** `bunx vitest run src/features/sync`. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -am "feat(sync): Not now after sign-in"`

### Task 8: Delete account in Settings → Profile

**Files:**

- Create: `src/features/settings/sections/DeleteAccount.tsx`
- Modify: `src/features/settings/sections/Profile.tsx` (render `<DeleteAccount />` when signed in), `src/stores/sync.ts` (`deleteAccount()`: calls `api.syncDeleteAccount`, then resets like `signOut`), `src/i18n/en.json`, `src/i18n/es.json`
- Test: `src/features/settings/settings.test.tsx`

**Interfaces:**

- Consumes: Task 5's `sync_delete_account`.

- [ ] **Step 1: Write the failing tests:**
  - `"delete account stays disabled until 'delete' is typed"`;
  - `"deleting calls the server and signs out"`: `syncDeleteAccount` is called and the store status becomes signed out;
  - `"a failed delete shows the error and keeps the user signed in"`;
  - `"no delete row when signed out"`.
- [ ] **Step 2: Run** `bunx vitest run src/features/settings`. Expected: FAIL.
- [ ] **Step 3: Implement** with the existing `Dialog`, `Input` and destructive `Button`. The dialog body lists what goes and what stays, as in spec §4.
- [ ] **Step 4: Run** `bun run test && bun run lint && bun run build`. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -am "feat(settings): delete the Nexum account"`

### Task 9: README lines and the live check

**Files:**

- Modify: `README.md`, `README.es.md` (one install line: first launch asks you to sign in with GitHub or Google, plus a link to `docs/PRIVACY.md` or `docs/PRIVACY.es.md`)

- [ ] **Step 1: Edit both READMEs**, then run `bunx prettier --check README.md README.es.md`. Expected: clean.
- [ ] **Step 2: Run every check:** `bun run lint`, `bun run test`, `bun run build`, `cd worker && bunx vitest run`, `cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`. Expected: all PASS.
- [ ] **Step 3: Commit:** `git commit -am "docs: first-launch sign-in and privacy policy in the READMEs"`
- [ ] **Step 4: Owner step.** The owner deploys the worker: `cd worker && bunx wrangler deploy`. The hand check then follows spec §Testing against the deployed worker.
