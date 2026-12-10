# Mobile Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Control the sessions open in desktop Nexum from a phone browser: list, live chat, permission answers, sending messages.

**Architecture:** The desktop makes a 256-bit key `K` and shows it as a QR link `https://<worker>/m#<K>`. Desktop and phone connect to a `Relay` Durable Object named by a channel id derived from `K`; every frame between them is AES-256-GCM sealed under a key derived from `K`. The desktop answers phone requests through the same session service the desktop UI uses. The phone app is a second Vite build served as the Worker's static assets.

**Tech Stack:** Rust (aws-lc-rs HKDF/AES-GCM, tokio-tungstenite, `qrcode` crate for the SVG), Cloudflare Worker + Durable Object (hibernated WebSockets), React + WebCrypto on the phone.

**Spec:** `docs/superpowers/specs/2026-12-10-mobile-control-design.md`

## Global Constraints

- The server only ever sees ciphertext and the channel id; never titles, messages, commands or `K`.
- `K` travels only in the URL fragment; the phone removes it from the address bar after reading it.
- Phone control is off until the user turns it on; turning it on requires the Nexum account sign-in (`AppAuth` signed in).
- Every user-facing string in `src/i18n/en.json` and `es.json` (phone strings under `mobile.*`, desktop under `phone.*`).
- No CLI credential, token or config folder is read or sent; frames never carry attachment paths.
- Free Cloudflare plan only: Durable Objects with SQLite storage, no paid bindings.
- Header comment and doc comments on everything; Conventional Commits; bun.

## Shared constants (both sides must match exactly)

- `K`: 32 random bytes, base64url without padding in the fragment.
- `channel = hex(HKDF-SHA256(ikm=K, salt=empty, info="nexum/v1/relay-channel", len=16))` (32 lowercase hex chars).
- `aead_key = HKDF-SHA256(ikm=K, salt=empty, info="nexum/v1/relay-key", len=32)`.
- Wire frame: base64url-nopad of `nonce(12) || ciphertext||tag`. AAD = `"nexum/v1/relay" || channel || dir` where `dir` is `"d"` (desktop→phone) or `"p"` (phone→desktop).
- Plaintext: JSON object with `t` (sender ms clock) plus the message fields. Receiver refuses `|now - t| > 300000` and any nonce seen in the last 10 minutes.
- Phone→desktop messages: `{type:"hello", phone, name}`, `{type:"ping", phone}` (every 25 s), `{type:"sessions"}`, `{type:"history", id}`, `{type:"send", id, text}`, `{type:"answer", id, requestId, decision}`.
- Desktop→phone messages: `{type:"sessions", computer, sessions:[{id, title, project, client, color, state, line, at}]}` with `state` ∈ `waiting|working|idle`, `{type:"history", id, events}`, `{type:"event", id, event}`, `{type:"error", code}`.
- Server control text (plaintext, not frames): to phones `"online"` / `"offline"` (desktop presence).

## Review Focus

1. A phone opens the page while the desktop is off: shows "Computer offline", recovers when it comes back without reload.
2. Phone control turned off (or Forget) while a phone is open: the phone shows "Pair again" (close code 4003 / 404), never a spinner forever.
3. The phone sends while the desktop chat of that session is on screen: the desktop chat keeps streaming the reply.
4. A replayed or tampered frame: dropped silently, nothing runs.
5. Phone and desktop answering the same permission: the second answer gets an error frame, not a crash.

---

### Task 1: Relay crypto (Rust) and the shared fixture

**Files:**

- Create: `src-tauri/src/relay/mod.rs`, `src-tauri/src/relay/crypto.rs`, `src-tauri/tests/fixtures/relay/vector.json`
- Modify: `src-tauri/src/lib.rs` (`pub mod relay;`)

**Interfaces:**

- Produces: `pub struct RelayKey([u8; 32])` with `generate() -> Self`, `from_b64(&str) -> Option<Self>`, `to_b64(&self) -> String`, `channel(&self) -> String`, `seal(&self, dir: Dir, msg: &serde_json::Value, now_ms: i64) -> String`; `pub enum Dir { ToPhone, ToDesktop }`; `pub struct Replay` with `open(&mut self, key: &RelayKey, dir: Dir, frame: &str, now_ms: i64) -> Option<Value>` (strips `t`).

- [ ] **Step 1: Tests** in `crypto.rs`: `round_trip_opens_once` (seal then open returns the message; same frame again → None), `wrong_direction_or_key_fails`, `stale_or_future_frames_fail` (t ± 300001 ms → None), `fixture_vector_matches` (reads `vector.json`: `{key, channel, frame, dir:"p", now, message}`; asserts `channel()` and that `open` yields `message`). Generate the fixture once with a throwaway test print; commit it.
- [ ] **Step 2:** `cargo test --lib relay::` → fails (module missing).
- [ ] **Step 3:** Implement with `aws_lc_rs::{hkdf, aead, rand}`; nonce random per frame; `Replay` keeps `HashMap<[u8;12], i64>` pruned of entries older than 10 min on each open.
- [ ] **Step 4:** Tests pass; `cargo clippy --all-targets -- -D warnings`.
- [ ] **Step 5:** Commit `feat(relay): encrypted frames for phone control`.

### Task 2: Worker relay

**Files:**

- Create: `worker/src/relay.ts`, `worker/test/relay.test.ts`
- Modify: `worker/src/index.ts`, `worker/src/env.ts`, `worker/wrangler.toml` (binding `RELAY` class `Relay`, migration tag `v2` `new_sqlite_classes = ["Relay"]`)

**Interfaces:**

- Routes: `GET /v1/relay/desktop?channel=` (bearer token; forwards with `x-sub` and `x-token-exp`), `GET /v1/relay/phone?channel=` (no token), `POST /v1/relay/forget?channel=` (bearer). Channel must match `/^[0-9a-f]{32}$/` else 400.
- `Relay` DO: storage key `owner` = sub. Desktop connect: no owner → store it; other owner → 403. Phone connect: no owner → 404; more than 5 phone sockets → 429. Socket tags `desktop` / `phone`. Desktop frames → every phone; phone frames → every desktop; text only, > 256 KiB → close 1009. On desktop connect/close send `online`/`offline` to phones; a new phone gets the current one. A desktop message after its token's `exp` closes it with 4001. Forget (owner only, else 403): delete storage, close all sockets 4003.

- [ ] **Step 1: Tests** (`relay.test.ts`, calling the DO stub like `live.test.ts`): `phone before any desktop is refused 404`, `desktop frames reach phones and phone frames reach the desktop`, `phones learn desktop presence`, `another account cannot take the channel` (403), `forget closes everyone with 4003 and phones then get 404`, `sixth phone is refused 429`, plus a route test that a bad channel id is 400 and `desktop` without a token is 401.
- [ ] **Step 2:** `cd worker && bun run test` → new tests fail.
- [ ] **Step 3:** Implement `relay.ts` with `ctx.acceptWebSocket(server, [tag])`, `webSocketMessage`, `webSocketClose`; routes in `index.ts`.
- [ ] **Step 4:** `bun run test && bun run typecheck` pass.
- [ ] **Step 5:** Commit `feat(worker): relay object for phone control`.

### Task 3: Session events for observers

**Files:**

- Modify: `src-tauri/src/sessions/service.rs`, `src-tauri/tests/session_service.rs`, `src/stores/app.ts`, `src/stores/app.test.ts`, `src/lib/api.ts`

**Interfaces:**

- Produces: `SessionService::subscribe(&self) -> tokio::sync::broadcast::Receiver<(Uuid, AgentEvent)>` (capacity 1024; every `Live::emit` also broadcasts; `Live` gains its session id and a sender clone); `SessionService::waiting(&self, id: Uuid) -> bool` (pending permission requests non-empty).
- Produces (Tauri): phone-originated work uses sink `remote_sink(app)` that emits `session://event` with `{sessionId, event}`; the store listens (in `load`) and calls its existing `onEvent(sessionId, event)`.

- [ ] **Step 1: Tests:** Rust `subscribers_see_every_event_with_its_session` (fake CLI send; receiver gets `UserMessage` and `TurnEnd` tagged with the id) and `waiting_reflects_pending_permissions`; Vitest `remote session events land in the chat` (mock `listen` for `session://event`, assert `events[id]` grows).
- [ ] **Step 2:** Run both → fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `cargo test`, `bun run test` pass.
- [ ] **Step 5:** Commit `feat(sessions): broadcast session events to observers`.

### Task 4: Desktop relay client and commands

**Files:**

- Create: `src-tauri/src/relay/protocol.rs`, `src-tauri/src/relay/client.rs`
- Modify: `src-tauri/src/relay/mod.rs`, `src-tauri/src/commands.rs`, `src-tauri/src/lib.rs`, `src-tauri/Cargo.toml` (`qrcode = { version = "0.14", default-features = false, features = ["svg"] }`)

**Interfaces:**

- Consumes: Task 1 `RelayKey`, `Replay`, `Dir`; Task 3 `subscribe`, `waiting`; `sync::secret_get/secret_put/secret_delete` with name `relay_key`; `AppAuth` as `TokenSource`.
- Produces: `protocol::handle(desk: &dyn Desk, msg: Value) -> Vec<Value>` with `#[async_trait] trait Desk { fn sessions(&self) -> Vec<Value>; fn history(&self, id: Uuid) -> Vec<AgentEvent>; async fn send(&self, id: Uuid, text: String) -> Result<(), String /*code*/>; async fn answer(&self, id: Uuid, request: String, decision: PermissionDecision) -> Result<(), String>; }`; `protocol::for_phone(event: &AgentEvent) -> Value` (attachments emptied, `ToolResult.output` strings cut to 2000 chars with `…`); `history` keeps the last 200 events.
- Produces (commands): `phone_status() -> PhoneStatus {enabled, link: Option<String>, qrSvg: Option<String>, phones: Vec<{name, connected}>}`, `phone_enable() -> PhoneStatus` (needs sign-in, else `ApiError` `phone.sign_in`), `phone_disable()` (POST forget, delete key). Event `phone://changed` when phones or state change. Phones: in-memory map phone id → name, last seen; connected = seen within 60 s.
- Client loop: like `realtime.rs` (backoff 1 s → 60 s, reopen a minute before token expiry, close 4001 → reconnect, 4003 → stop). Opens frames with `Replay`; for every broadcast event sends `{type:"event"}`; after `UserMessage`, `TurnEnd`, `PermissionRequest`, `Exited` events also sends a fresh `sessions`.

- [ ] **Step 1: Tests** in `protocol.rs` with a fake `Desk`: `sessions_request_lists_sessions`, `send_runs_and_errors_come_back_as_codes` (fake send returns `Err("session.busy")` → `{type:"error", code:"session.busy"}`), `answer_passes_the_decision`, `unknown_messages_are_ignored`, `phone_events_drop_attachment_paths_and_trim_tool_output`, `history_keeps_the_last_200`.
- [ ] **Step 2:** Fail.
- [ ] **Step 3:** Implement protocol, client, `AppDesk` (real `Desk` over `SessionService`, db, accounts colors, project names; `line` = last text ≤ 80 chars; send uses `remote_sink`), commands, start the client at launch when a key exists.
- [ ] **Step 4:** `cargo test`, clippy, fmt.
- [ ] **Step 5:** Commit `feat(relay): desktop side of phone control`.

### Task 5: Desktop Phone dialog

**Files:**

- Create: `src/features/phone/PhoneDialog.tsx`, `src/features/phone/PhoneDialog.test.tsx`
- Modify: `src/features/accounts/Rail.tsx` (settings menu item "Phone"), `src/lib/api.ts`, `src/i18n/en.json`, `src/i18n/es.json`

**Interfaces:** Consumes Task 4 commands. Matches mockup screen 1: switch, QR (`<img src="data:image/svg+xml;utf8,...">`), the how-to text, phones list with dot + "Connected now"/"Not connected", one "Forget phones" button (re-pairs: disable then enable). Not signed in: the switch is replaced by a line and a button that opens the existing sync sign-in.

- [ ] **Step 1: Tests:** `off shows the switch only`, `turning on shows the QR and the phones`, `forget asks the backend to re-pair`, `not signed in offers sign-in`.
- [ ] **Step 2:** Fail. **Step 3:** Implement. **Step 4:** `bun run test`, `bun run lint` exit 0.
- [ ] **Step 5:** Commit `feat(phone): pair a phone from settings`.

### Task 6: The phone app

**Files:**

- Create: `mobile/index.html`, `mobile/main.tsx`, `mobile/relay.ts`, `mobile/relay.test.ts`, `mobile/App.tsx`, `mobile/App.test.tsx`, `mobile/public/manifest.webmanifest`, `mobile/public/icon.png` (copy of `src-tauri/icons/128x128@2x.png`), `vite.mobile.config.ts`
- Modify: `package.json` (`build:mobile`), `vite.config.ts` (test include `mobile/**`), `worker/wrangler.toml` (`[assets] directory = "./public"`), `worker/package.json` (`deploy` builds mobile first), `.gitignore` (`worker/public/`), `src/i18n/*.json` (`mobile.*`), `eslint.config.*` if it limits paths

**Interfaces:**

- `relay.ts`: `keyFromFragment(hash: string): Promise<Relay | null>`, `class Relay { channel; seal(msg): Promise<string>; open(frame): Promise<object|null> }` (same rules as Task 1, WebCrypto), `connect(relay, onMessage, onState)` with states `connecting|online|offline|unpaired`, reconnect backoff, `ping` every 25 s; key kept in `localStorage["nexum.relay"]`; `history.replaceState` drops the fragment.
- `App.tsx`: three states: unpaired ("Scan the QR code in Nexum → Settings → Phone"), sessions list (mockup screen 2: by project, waiting first, badge in account color, line, relative time, connection pill), one session (mockup screen 3: reuses `ChatTranscript` + `buildTranscript`, a small composer, `onAnswer` → `answer`). Errors from `{type:"error"}` show as a toast using `errors.*` strings.

- [ ] **Step 1: Tests:** `relay.test.ts`: `opens the Rust fixture frame` (same `vector.json`), `sealed frames open once`; `App.test.tsx`: `no key shows pairing help`, `sessions list puts waiting first`, `opening a session asks for its history and shows it`, `sending posts a send frame`, `offline shows the offline pill`.
- [ ] **Step 2:** Fail. **Step 3:** Implement. **Step 4:** `bun run test`, `bun run lint`, `bun run build:mobile` succeed.
- [ ] **Step 5:** Commit `feat(mobile): phone app for controlling sessions`.

### Task 7: Docs and check

- [ ] Update `docs/DESIGN.md` (mobile control built; ungated for now; worker redeploy needed), check the phone page in the browser preview at a phone size against a local `wrangler dev`, run every check, commit `docs: mobile control`.
