# First-launch sign-in, account deletion and privacy policy: design

Date: 2026-12-11. Status: draft for the owner's approval. Mockup: `.superpowers/mockups/first-launch.html` (git-ignored), version 2 with the "GitHub + Google only" and "Required" toggles.

## Intent

From 0.1.0 on, every Nexum user has a Nexum account. The first time Nexum opens, it shows a full-window sign-in screen instead of the work area, modelled on a reference the owner chose: a large serif headline, one line under it, and a rounded card with full-width "Continue with …" buttons. An account is what sync between computers and phone control are built on. Making it the front door gives every user one identity from day one.

Because every user now has an account, two things come with it: a privacy policy that says what the server keeps, and a way for anyone to delete their account and everything the server holds for it.

## Goals

- First launch, and any time the app is signed out, shows the sign-in screen. There is no way past it without signing in.
- Sign-in uses GitHub or Google, the two providers the sync server supports. Each button opens the browser straight at that provider.
- Right after sign-in, sync setup is offered but optional: a **Not now** button goes straight to the app.
- Settings gets **Delete account**, which removes everything the server holds for the account in one step.
- A privacy policy, in English and Spanish, served by the sync server at `/privacy` and linked from the sign-in screen.

## Non-goals

- **Email sign-in.** There's no domain to send mail from. It's a follow-up once a domain exists, using Better Auth's built-in email one-time-code sign-in. The screen shows no email field until then.
- **Other providers** (Apple and the like).
- **Changes to sync itself,** pairing, recovery or phone control, beyond the "Not now" button and account deletion.

## Anti-goals (a failure even if it technically works)

- **Locking a signed-in user out.** Once signed in, Nexum must start and work with no network and with the server down. Only sync and phone control wait for the server.
- **Nexum handling a GitHub or Google password, or showing their pages inside its window.** Sign-in always finishes in the system browser, as it does today.
- **Touching CLI credentials** (rule 2). Deleting a Nexum account never deletes or reads a CLI's sign-in, inside or outside Nexum's own account folders.
- **Deleting local work when the account is deleted.** Local projects, sessions and history stay on the computer.

## Constraints

- CLAUDE.md rules 1 to 6. Every string goes in `src/i18n/en.json` and `es.json`. The repository is in English; the Spanish policy is the one other Spanish file (see below).
- The app's design tokens (`src/index.css`) in dark and light, and widths from 375 to 1280.
- The redesign's components (Button, Dialog and the like) are reused. No new UI library.
- No new dependencies in the app or the worker.

## Approaches

1. **A local gate (picked).** The app decides from its own stored sign-in state, which `sync_status` already reads from local storage with no network call. Signed out → sign-in screen; signed in → the app. Offline and server-down starts work, because nothing is asked of the server.
2. **Ask the server at every start.** Rejected: it locks users out offline or when the server is down, which is an anti-goal.
3. **A sign-in form inside Nexum's window** (an embedded web view of GitHub or Google). Rejected: it puts provider pages inside the app, which is an anti-goal, and GitHub and Google discourage sign-in in embedded web views.

The owner picked: GitHub and Google only; sign-in required; sync setup optional with "Not now"; a drafted privacy policy; a Delete account button in Settings; the mockup's headline and tagline.

## The design

### 1. The sign-in screen (frontend)

- **When it shows:** `App` renders it in place of the shell whenever `status.configured && !status.auth.signedIn`. It's a full window with no rail, sidebar or panes behind it. A build with no sync configuration (`configured: false`, such as a contributor's build) skips the screen and opens the app as today, because it couldn't sign in.
  - While the first `sync_status` hasn't answered, App shows the existing startup state, never a flash of the work area.
- **Content** (copy decided, Spanish in `es.json`):
  - the Nexum mark;
  - headline: "Every agent, one place";
  - tagline: "Your AI coding CLIs, side by side, on every computer";
  - a card with **Continue with GitHub** and **Continue with Google**;
  - under the buttons: "Sign-in finishes in your browser. By continuing you accept Nexum's Privacy Policy." The link opens `{sync URL}/privacy` in the system browser.
  - a footer: "Your Claude Code, Codex, Gemini and OpenCode logins stay on this computer and never sync."
- **Type:** the headline and tagline use the system serif stack (`ui-serif, "New York", Georgia, serif`); everything else uses Inter. No font file is added.
- **Waiting state:** after a button is pressed, the card shows a spinner, "Finish signing in in your browser", "We opened a page for {provider}. Come back here when it says you're done." and **Cancel**.
  - Cancel returns to the buttons. The loopback listener is left to time out, as today; a late browser callback after Cancel is ignored.
- **Errors:** a refused or failed sign-in returns to the buttons with the existing error text in a line above them.
- **Accessibility:** buttons are real buttons with visible focus, the headline is the page's `h1`, the spinner has an accessible label, and Esc does nothing (nothing to dismiss).
- **Sign-out and account deletion** both lead back to this screen, because the gate re-reads the status.

### 2. Going straight to the provider

- `sync_sign_in` gains an optional `provider: "github" | "google"` argument; Rust refuses any other value. `sign_in_url` adds it to the authorize URL as `provider=<name>`, together with `prompt=login`.
- **`prompt=login` (my call, from the builder check):** without it, a browser that still has a Nexum web session skips `/login`, and the button's choice is ignored. Signing out of GitHub and pressing "Continue with Google" would then sign back into GitHub. With `prompt=login`, Better Auth always shows `/login` unless the session was created for this very request. That is checked in `better-auth` 1.7.30: `authorize` re-prompts on `prompt=login`, and `signParams` passes every authorize parameter, `provider` included, on to the login page. Cost if wrong: one extra sign-in step when a session was still valid.
- The worker's `/login` page (`worker/src/pages.ts`) reads `provider` from its own URL. If it is `github` or `google`, the page starts that social sign-in at once (the same request its buttons send today) and shows "Opening {provider}…", with both buttons still there as a fallback. Any other value is ignored and the page works as today.
- **Cancel really cancels (my call):** the app aborts the pending `sync_sign_in`. The loopback listener closes, and a code that arrives later is never exchanged. Today, a late finish in the browser would still sign the user in.
- The existing result page (approved, with photo and name) is unchanged.

### 3. "Not now" for sync setup

- After sign-in, the existing flow continues: on a first device, sync setup with the recovery key; on a device for an account that already syncs, the join and approval screens.
- Both of those first screens get a **Not now** button. It closes the flow and shows the app. Nothing is written, the device stays not set up, and Settings → Sync and devices offers setup later, exactly as for a signed-in user who never set up sync today.
- Once the recovery key has been shown, the flow can't be left with "Not now". It ends with the key confirmation as today, because the key exists only on this screen.

### 4. Delete account

- **Settings → Profile** (the account section) gets a **Delete account** row with a short explanation and a destructive button.
- **The dialog:**
  - title "Delete your Nexum account?";
  - body listing what goes: your sign-in, your encrypted synced data, your paired devices and phones;
  - body listing what stays: everything on this computer, and your CLI logins;
  - the user types `delete` to enable the destructive button;
  - it can't be undone.
- **The app's order:**
  1. if phone control is on, forget this device's relay channel (the existing `phone_disable` path), best effort;
  2. call the new server route;
  3. on success, run the local part of sign-out (forget tokens, clear the synced profile photo, drop this device's sync keys and sync state, so a new account never reuses them);
  4. the gate shows the sign-in screen.

  If the server call fails, nothing local changes and the dialog shows the error.

- **The new worker route: `POST /v1/account_delete`,** authenticated like the other `/v1/*` routes. It runs in this order:
  1. erase the caller's Durable Object data (`USER` keyed by `sub`: records, trust list, devices, key handouts, recovery data), leaving only a **tombstone** row: `deleted_at`;
  2. delete the caller's rows in D1: `oauthAccessToken`, `oauthRefreshToken`, `oauthConsent`, `session` and `account` by `userId`, then `user`. `verification` rows have no user column, and they expire on their own within minutes;
  3. return 204.

  Doing the Durable Object first means a failure halfway leaves an account that still exists but has no data, which the user can retry. It never leaves orphaned data with no account to reach it.

- **The tombstone (my call, from the builder check):** access tokens are JWTs checked without D1 and live up to 600 s, so other computers could keep pushing for up to 10 minutes after a deletion. That would recreate data in an account that no longer exists. With the tombstone, the Durable Object refuses every call and every `/v1/live` connection with **401 `{"message":"account deleted"}`** (410 already means "wiped" to the app), and closes open live sockets when deletion runs. The tombstone holds only the opaque `sub` (a random id, as the object's name) and the deletion time; the privacy policy says so. Cost if wrong: one tiny object per deleted account, kept indefinitely.
- **Other computers after deletion:** their next server call gets 401 "account deleted" or a refused refresh. The app treats both as a deletion: it forgets its tokens, keys and sync state (as on the deleting computer), keeps local data, and its gate shows the sign-in screen.
- **Relay objects** are keyed by random channel ids, not by user. They hold only the channel's owner id and, when idle, nothing else. This device forgets its own channel (step 1). Channels belonging to the user's other devices stop working, because their tokens no longer verify. _My call:_ no sweep of other devices' relay objects. Cost if wrong: a few idle objects holding an opaque id for a deleted account.

### 4b. Sync keys belong to one account (my call, from the builder check)

- Device keys today record no account, so a computer that kept its keys could encrypt records into a different account after the user signs in again.
- After every sign-in, the app stores the account's `sub` (from userinfo, kept with the tokens) in `sync_state` (key `account`; no migration, because the table is key/value). If it differs from the stored one, the app drops this device's sync keys, outbox and cursor before anything syncs (the existing `forget`). Local projects and history stay, and the user sets up or joins sync again.
- Cost if wrong: a user who signs into a different account on purpose sets up sync again, which is the right outcome anyway.

### 4c. Offline start (fix found by the builder check)

- `sync_status` currently asks the server whether the account already has synced data whenever a signed-in device isn't set up. That is exactly the "Not now" state.
- That check becomes best effort: offline, `accountHasData` is `null` and the status still returns. The gate then depends only on the local sign-in state.

### 5. Privacy policy

- `docs/PRIVACY.md` (English) and `docs/PRIVACY.es.md` (Spanish). This adds a second Spanish file next to `README.es.md`; CLAUDE.md rule 6 is updated to list it.
- **Content, in plain language:**
  - **Who runs the service:** the Nexum project; the contact is the repository.
  - **What the server stores:**
    - name, email and profile picture URL from GitHub or Google;
    - sign-in records and tokens;
    - encrypted sync data the server can't read;
    - device public keys and pairing requests;
    - relay connections for phone control, which pass messages without keeping them.
  - **What never leaves your computer:** CLI logins and credentials, and your keys' private halves.
  - **Where it runs:** Cloudflare (Workers, D1, Durable Objects).
  - **How long data is kept:** until you delete the account. Sign-out keeps the account. After deletion, only a marker with the account's random id and the deletion time stays, so that other computers can't write to it again.
  - **How to delete everything:** Settings → Profile → Delete account.
  - **What Nexum never does:** no ads, no selling data, no analytics.
  - **Changes:** dated versions in the repository.
- The policy is marked as a draft for the owner to check; it is not legal advice.
- **Serving:** the worker serves `GET /privacy` in the reader's language, picked with the existing `pickLang`. It renders in the same plain HTML style as `/login`. The text is bundled into the worker at build time from the two Markdown files. The `/login` page also links to it.

### 6. Text and docs

- All new UI strings go in both `en.json` and `es.json`.
- README.md and README.es.md: the "no API keys" principles stay. The install section gains one line saying the first launch asks you to sign in with GitHub or Google, and links the privacy policy.
- `docs/RELEASING.md` is unchanged.

## Testing

- **Vitest:**
  - the gate (signed out shows the screen, signed in shows the app, not configured shows the app, no flash while loading);
  - each provider button calls `syncSignIn` with its provider;
  - the waiting state and Cancel;
  - "Not now" closes setup without writing anything;
  - the Delete account dialog stays disabled until `delete` is typed, and a server failure changes nothing locally.
- **cargo test:**
  - `sign_in_url` with and without `provider`;
  - the local part of deletion clears tokens, keys and sync state, leaving projects and sessions in place;
  - signing in to a different account drops the old keys before syncing, while the same account keeps them;
  - `sync_status` answers with `accountHasData: null` when the server can't be reached;
  - a cancelled sign-in never exchanges a late code;
  - `guard_credentials` still passes.
- **Worker tests:**
  - `/login?provider=github` starts GitHub sign-in, and an unknown provider is ignored;
  - `account_delete` removes the caller's Durable Object data and D1 rows and no one else's;
  - after deletion, the tombstone refuses calls made with a still-valid access token (401 "account deleted") and refresh fails;
  - `/privacy` serves English and Spanish.
- **Hand check:** a fresh data folder shows the screen in dark and light at 375, 800 and 1280 wide. Sign in with GitHub and with Google, then "Not now", sign out, and Delete account against the live worker.

## Left to the builder

- The exact component and file names, following `src/features/sync/`.
- How the Markdown policy is turned into HTML for the worker. A tiny build-time step, or the HTML checked in next to the Markdown and generated by a script; no new dependency either way.
- Where the "Opening {provider}…" fallback text sits on `/login`.

## Owner steps

- Deploying the worker after the change (`wrangler deploy` from `worker/`). The owner runs it; the plan gives the exact command.
- No migration is needed: deletion uses existing tables.
