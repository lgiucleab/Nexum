# Phase 0 (Validation Prototypes) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A minimal, public, CI-green Nexum scaffold in which each of the five phase-0 questions has been answered with real code, recorded in `docs/SPIKES.md`.

**Architecture:** Tauri 2 app. Rust core holds the `AgentAdapter` trait, a Claude adapter that drives `claude -p` in stream-json mode, a permission bridge (Nexum binary as a stdio MCP server talking to the app over local IPC) and a PTY service. The React frontend is one debug screen: raw normalized events from a chat session, and an xterm.js terminal. Spikes that need real CLIs and accounts are `#[ignore]` Rust integration tests, run by hand; their recorded output becomes fixtures for normal tests.

**Tech Stack:** Tauri 2, Rust (tokio, serde, serde_json, thiserror, async-trait, uuid v7, chrono, portable-pty, which, interprocess, rmcp), React + TypeScript + Vite, Tailwind, react-i18next, xterm.js, bun, Vitest, ESLint (+ eslint-plugin-i18next), Prettier.

**Spec:** `docs/DESIGN.md` (sections 2, 6, 7, 8). Original brief: `PROMPT.md`.

## Global Constraints

- No provider APIs, no API keys. Only the official CLIs.
- Never read, copy, move or send credentials or tokens. No code may open, stat or parse a CLI credential file or keychain entry. Sign-in is done by the user running the CLI in a terminal.
- Account switching is manual only.
- macOS, Windows and Linux: paths via `std::path`/`PathBuf`, no `sh -c`/bash, CLIs resolved with the `which` crate (handles `PATHEXT`, `.cmd` shims).
- Every user-visible string goes through react-i18next; `src/i18n/en.json` and `src/i18n/es.json` have identical key sets.
- Everything in English except `src/i18n/es.json` and `README.es.md`.
- Header comment in every file; `///` on every Rust item, TSDoc on every TS function/component/hook; inline comments on non-obvious logic; all in English, explaining why.
- Conventional Commits, small commits. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Package manager: bun. Bundle identifier: `io.github.lgiucleab.nexum`.
- Repository: public `github.com/lgiucleab/Nexum`, license AGPL-3.0.
- Never commit secrets. Recorded fixtures are redacted (see Task 4).
- Phase 0 has no SQLite (that arrives in phase 1 with SQLCipher).

## Review Focus

1. **Windows CLI shims** — `claude`, `codex`, `gemini`, `opencode` installed by npm/bun on Windows are `.cmd` files; spawning by bare name fails. Expected: discovery finds them. Test in Task 3 (`discovery_resolves_cmd_shim_on_windows`, `cfg(windows)`, run in CI).
2. **Paths with spaces and non-ASCII** — app data on macOS is under `Application Support`; users have projects like `~/Código/mi app`. Expected: spawn works. Test in Task 3 (`spawn_args_keep_paths_with_spaces_intact`).
3. **Unknown or malformed stream lines** — a CLI upgrade adds event types or prints a non-JSON warning. Expected: parser yields `AgentEvent::Unknown`/skips, never panics, keeps reading. Test in Task 4 (`parse_line_tolerates_unknown_and_garbage`).
4. **Personal data in recorded fixtures** — init/result events can carry emails, org IDs, home paths. Expected: committed fixtures contain none. Test in Task 4 (`fixtures_contain_no_personal_data`).
5. **Orphaned CLI processes** — app quits or session is shut down mid-turn. Expected: the child (and its PTY) is gone within 3 s. Test in Task 4 (`shutdown_kills_child_within_timeout`) and Task 8 (`pty_kill_ends_process`).

Plus a standing guard for rule 2: Task 3 adds `no_credential_paths_in_source`.

---

## File Structure

```
.github/workflows/ci.yml            lint + test + build on 3 OSes
.github/workflows/release.yml       tauri-action on v* tags, installers on the release
.github/workflows/cla.yml           CLA Assistant Lite (signatures stored in-repo)
.github/ISSUE_TEMPLATE/{bug_report,feature_request}.yml
.github/pull_request_template.md
LICENSE  README.md  README.es.md  CONTRIBUTING.md  CLA.md  CLAUDE.md
docs/DESIGN.md  docs/SPIKES.md  docs/adr/0001-record-architecture-decisions.md
src-tauri/src/main.rs               entry; dispatches `nexum mcp-permission` subcommand vs GUI
src-tauri/src/lib.rs                Tauri builder, command registration
src-tauri/src/events.rs             AgentEvent, UsageInfo, PermissionDecision
src-tauri/src/adapters/mod.rs       AgentAdapter/AgentSession traits, Capabilities, SpawnOptions, AccountRef
src-tauri/src/adapters/discovery.rs CLI discovery (PATH + known folders + override)
src-tauri/src/adapters/claude.rs    Claude adapter: args, parse_line, session
src-tauri/src/adapters/pty.rs       PTY service (portable-pty)
src-tauri/src/permissions/mod.rs    bridge server in the app (IPC listener, pending requests)
src-tauri/src/permissions/mcp.rs    stdio MCP server (`nexum mcp-permission`)
src-tauri/src/commands.rs           Tauri commands for the debug screen
src-tauri/tests/fixtures/claude/*.jsonl  redacted recordings
src-tauri/tests/spike_*.rs          #[ignore] live spikes
src/main.tsx  src/App.tsx
src/i18n/index.ts  src/i18n/en.json  src/i18n/es.json  src/i18n/i18n.test.ts
src/features/debug/DebugScreen.tsx  src/features/debug/TerminalPane.tsx  src/features/debug/EventLog.tsx
```

Engineer's call: the spec's single `AgentAdapter` is split into `AgentAdapter` (spawn, supports) and `AgentSession` (everything per-process), because one adapter spawns many sessions. All spec operations are kept.

---

### Task 1: Repository, scaffold and project docs

**Files:**

- Create: everything under the scaffold (`bun create tauri-app`, template `react-ts`, manager `bun`), `LICENSE` (AGPL-3.0 full text from gnu.org), `README.md`, `README.es.md`, `CONTRIBUTING.md`, `CLA.md` (adapted from the Apache Individual CLA v2.2, project name Nexum, owner lgiucleab, with a note that the owner should have it legally reviewed), `CLAUDE.md`, `.gitignore`, `.prettierrc`, `eslint.config.js`, `docs/adr/0001-record-architecture-decisions.md`, `src/i18n/*`, issue/PR templates
- Keep: `PROMPT.md`, `docs/DESIGN.md`, this plan

**Interfaces:**

- Produces: `bun run lint` (ESLint + Prettier check), `bun run test` (Vitest), `bun run tauri dev`; i18n via `useTranslation()` with namespace `translation`.

- [ ] **Step 1:** Scaffold into a temp dir and move into the repo root (it is not empty). Add Tailwind (Vite plugin), react-i18next, Vitest, ESLint with `eslint-plugin-i18next` rule `i18next/no-literal-string: error` for `src/**/*.tsx`, Prettier. Set identifier `io.github.lgiucleab.nexum`, product name `Nexum`.
- [ ] **Step 2: Write the failing test** `src/i18n/i18n.test.ts`:

```ts
import en from "./en.json";
import es from "./es.json";
const keys = (o: object, p = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) =>
    typeof v === "object" ? keys(v, `${p}${k}.`) : [`${p}${k}`],
  );
test("en and es have the same keys", () => expect(keys(es).sort()).toEqual(keys(en).sort()));
const values = (o: object): unknown[] =>
  Object.values(o).flatMap((v) => (typeof v === "object" ? values(v) : [v]));
test("no empty translations", () =>
  [en, es].forEach((f) => values(f).forEach((v) => expect(v).not.toBe(""))));
```

- [ ] **Step 3:** Run `bun run test` — expect FAIL (files missing). Create `en.json`/`es.json` with `app.title`, `debug.*` keys used later; replace scaffold strings in `App.tsx` with `t()`. Run again — expect PASS. Run `bun run lint` — expect clean.
- [ ] **Step 4:** Write `CLAUDE.md`: the six rules verbatim from DESIGN §2, stack, folder map, commands (`bun install`, `bun run tauri dev`, `bun run lint`, `bun run test`, `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`, `cargo test`, `cargo test -- --ignored spike_` with a warning that spikes use real accounts), comment rules, commit rules. READMEs: what Nexum is, status "phase 0, not usable yet", the rules, build from source, license.
- [ ] **Step 5:** `git init -b main`, commit (`chore: scaffold Tauri 2 + React app with i18n and project docs`), `gh repo create lgiucleab/Nexum --public --source . --push`.

### Task 2: CI and release workflows

**Files:** Create `.github/workflows/ci.yml`, `release.yml`, `cla.yml`

- [ ] **Step 1:** `ci.yml` on push and pull_request. Job `lint` (ubuntu): `bun install --frozen-lockfile`, `bun run lint`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`. Job `test` matrix `[macos-latest, windows-latest, ubuntu-22.04]`: `bun run test`, `cargo test`. Job `build` same matrix: `bun run tauri build` (Linux deps: `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`). Cache cargo and bun.
- [ ] **Step 2:** `release.yml` on tag `v*`: `tauri-apps/tauri-action` matrix on the three OSes, draft release, unsigned (signing secrets later).
- [ ] **Step 3:** `cla.yml`: `contributor-assistant/github-action`, document `CLA.md`, signatures in `signatures/cla.json` on branch `cla-signatures`, allowlist `lgiucleab`, bots.
- [ ] **Step 4:** Commit `ci: add lint, test and build on macOS, Windows and Linux`, push, then `gh run watch` — expected: all jobs green. Fix until green.

### Task 3: Core types, adapter traits, CLI discovery, rule-2 guard

**Files:** Create `src-tauri/src/events.rs`, `src-tauri/src/adapters/mod.rs`, `src-tauri/src/adapters/discovery.rs`; Test: inline `#[cfg(test)]` modules and `src-tauri/tests/guard_credentials.rs`

**Interfaces — Produces:**

```rust
// events.rs
pub enum AgentEvent {
    SessionStarted { cli_session_id: String, model: Option<String> },
    TextDelta { text: String },
    ToolCall { id: String, name: String, input: serde_json::Value },
    ToolResult { id: String, output: serde_json::Value, is_error: bool },
    Diff { path: PathBuf, unified: String },
    PermissionRequest { id: String, tool: String, input: serde_json::Value },
    Usage(UsageInfo),
    TurnEnd { cost_usd: Option<f64>, is_error: bool },
    Error { message: String },
    Unknown { raw: String },
}
pub struct UsageInfo { pub five_hour_pct: Option<f64>, pub five_hour_resets_at: Option<DateTime<Utc>>,
                       pub seven_day_pct: Option<f64>, pub seven_day_resets_at: Option<DateTime<Utc>> }
pub enum PermissionDecision { Allow, Deny, AlwaysAllow }
// all: Debug, Clone, Serialize, Deserialize (serde tag = "type", rename_all = "snake_case")

// adapters/mod.rs
pub enum ClientKind { Claude, Codex, Gemini, OpenCode }
pub struct AccountRef { pub id: Uuid, pub client: ClientKind, pub config_dir: Option<PathBuf> } // None = CLI default folder
pub struct SpawnOptions { pub model: Option<String>, pub resume: Option<String>,
                          pub permission_mode: Option<String>, pub extra_args: Vec<String> }
pub struct Capabilities { pub chat: bool, pub permissions: bool, pub usage: bool, pub resume: bool, pub terminal_only: bool }
pub struct Spawned { pub session: Box<dyn AgentSession>, pub events: tokio::sync::mpsc::Receiver<AgentEvent> }
#[async_trait] pub trait AgentAdapter: Send + Sync {
    fn supports(&self) -> Capabilities;
    async fn spawn(&self, account: &AccountRef, project_dir: &Path, options: SpawnOptions) -> Result<Spawned, AdapterError>;
}
#[async_trait] pub trait AgentSession: Send {
    async fn send_message(&mut self, text: &str, attachments: &[PathBuf]) -> Result<(), AdapterError>;
    async fn answer_permission(&mut self, id: &str, decision: PermissionDecision) -> Result<(), AdapterError>;
    fn usage(&self) -> Option<UsageInfo>;
    async fn interrupt(&mut self) -> Result<(), AdapterError>;
    async fn shutdown(&mut self) -> Result<(), AdapterError>;
}
pub enum AdapterError { CliNotFound(ClientKind), Spawn(String), Io(std::io::Error), Protocol(String), Unsupported(&'static str) } // thiserror

// adapters/discovery.rs
pub fn find_cli(client: ClientKind, override_path: Option<&Path>) -> Option<PathBuf>;
pub fn binary_name(client: ClientKind) -> &'static str; // "claude", "codex", "gemini", "opencode"
pub fn isolation_env(client: ClientKind) -> Option<&'static str>; // Claude → "CLAUDE_CONFIG_DIR", Codex → "CODEX_HOME"; Gemini/OpenCode filled in Task 7
```

- [ ] **Step 1: Write failing tests:** `find_cli_prefers_override` (override to a temp file wins), `find_cli_checks_bun_and_npm_folders` (a fake `codex` in a temp `HOME/.bun/bin` is found when PATH lacks it — set via an injectable search list, not by mutating the real HOME), `discovery_resolves_cmd_shim_on_windows` (`#[cfg(windows)]`: temp `claude.cmd` found), `agent_event_round_trips_json` (serialize → deserialize equal; `TextDelta` serializes with `"type":"text_delta"`).
- [ ] **Step 2: Write failing guard** `tests/guard_credentials.rs::no_credential_paths_in_source`: walks `src-tauri/src` and `src/`, fails if any file contains `.credentials.json`, `auth.json`, `oauth_creds.json`, `Claude Code-credentials`, `keychain`, `keyring` (allow-list: this test file only). Phase 1 adds Nexum's own SQLCipher key module to the allow-list for `keyring`, since that key is Nexum's, not a CLI credential.
- [ ] **Step 3:** Run `cargo test` — FAIL. Implement. Known folders searched after PATH: `~/.bun/bin`, `~/.npm-global/bin`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `%APPDATA%\npm`, `%USERPROFILE%\.bun\bin`. Run — PASS.
- [ ] **Step 4:** Commit `feat(adapters): add AgentAdapter traits, normalized events and CLI discovery`.

### Task 4: Spike 1 — Claude stream-json, multi-turn and resume

**Files:** Create `src-tauri/src/adapters/claude.rs`, `src-tauri/tests/spike_claude_stream.rs`, `src-tauri/tests/fixtures/claude/{multi_turn,resume,tool_use}.jsonl`, `scripts/redact-fixture.ts`; start `docs/SPIKES.md`

**Interfaces:**

- Consumes: Task 3 types.
- Produces: `pub struct ClaudeAdapter { pub cli_override: Option<PathBuf> }` implementing `AgentAdapter`; `pub fn build_args(opts: &SpawnOptions) -> Vec<OsString>`; `pub fn parse_line(line: &str) -> Vec<AgentEvent>`; `pub fn encode_user_message(text: &str) -> String` (one stream-json input line).

- [ ] **Step 1: Record.** Write `spike_claude_stream.rs::spike_claude_multi_turn` (`#[ignore]`): spawn `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages` in a temp git repo, send "Reply with the word one", wait for `result`, send "Reply with the word two", wait, then shutdown; tee raw stdout to `target/spike-out/multi_turn.jsonl`. A second test `spike_claude_resume` restarts with `--resume <session_id>` and asks "What word did you say first?". A third asks it to create `hello.txt` with `--permission-mode acceptEdits` for a tool-use recording. Run `cargo test --test spike_claude_stream -- --ignored --nocapture`.
- [ ] **Step 2:** Redact with `bun scripts/redact-fixture.ts in out`: replace emails, UUIDs other than session ids (kept but re-mapped consistently), absolute home paths → `/HOME`, org/account ids → `REDACTED`. Copy to `tests/fixtures/claude/`.
- [ ] **Step 3: Write failing tests** in `claude.rs`: `parses_multi_turn_fixture` (two `TurnEnd`, ≥1 `TextDelta` each, joined deltas of turn 1 contain "one", first event `SessionStarted` with non-empty id), `parses_tool_use_fixture` (a `ToolCall` named `Write` followed by a `ToolResult` with same id), `parse_line_tolerates_unknown_and_garbage` (`"not json"` → `[]` or `[Unknown]`; `{"type":"future_thing"}` → `[Unknown]`; no panic), `build_args_includes_resume` (`resume: Some("abc")` → contains `--resume`, `abc`), `spawn_args_keep_paths_with_spaces_intact` (config dir `…/Application Support/x` passed as one env value, project dir with `Código/mi app` as cwd), and `fixtures_contain_no_personal_data` (no `@` followed by a domain, no `/Users/`, `/home/`, `C:\\Users`).
- [ ] **Step 4:** Implement `parse_line` and `ClaudeAdapter`/`ClaudeSession` (tokio `Command`, stdin writer, stdout line reader task → mpsc; stderr captured to `Error` events; `config_dir: Some(d)` sets `CLAUDE_CONFIG_DIR=d`, `None` leaves env untouched). `interrupt` sends the stream-json interrupt control message if the CLI supports it, else kills. Run `cargo test` — PASS.
- [ ] **Step 5: Write failing test** `shutdown_kills_child_within_timeout`: spawn a fake CLI (a tiny test binary target `fake_cli` that echoes a fixture and then sleeps), call `shutdown()`, assert process exits within 3 s. Implement (close stdin, wait 1 s, then kill; `kill_on_drop(true)`). PASS.
- [ ] **Step 6:** Record in `docs/SPIKES.md` §1: works / does not / fallback, CLI version tested. Commit `feat(claude): drive Claude Code in stream-json mode with multi-turn and resume`.

### Task 5: Spike 2 — usage limits data

**Files:** Modify `claude.rs`; create `src-tauri/tests/spike_claude_usage.rs`, `scripts/statusline/nexum-statusline.mjs` (only if needed); fixture `tests/fixtures/claude/statusline_input.json` (if needed)

- [ ] **Step 1:** `spike_claude_usage` (`#[ignore]`): from the Task 4 recordings and a fresh one, search every event for `rate_limit`/`five_hour`/`seven_day`. Write the finding to SPIKES §2.
- [ ] **Step 2a (if present):** failing test `parses_rate_limits` on the fixture → `AgentEvent::Usage(UsageInfo { five_hour_pct: Some(_), .. })`; implement in `parse_line`.
- [ ] **Step 2b (if absent):** statusline route. Script (Node, already required by CLIs installed via npm/bun; no bash) reads stdin JSON and writes it atomically to `<config_dir>/nexum/usage.json`, prints a short status line. Spawn passes it via `--settings '{"statusLine":{"type":"command","command":"node <abs path>"}}'` so the account's own settings file is never edited. Spike checks whether statusline even runs in `-p` mode; if not, record that it only works in terminal mode and test there. Failing test `parses_statusline_usage` on the fixture → `UsageInfo`; implement `pub fn parse_statusline_usage(json: &str) -> Option<UsageInfo>`.
- [ ] **Step 3:** Run tests — PASS. SPIKES §2 with route chosen and fallback. Commit `feat(usage): read Claude rate limits via <route>`.

### Task 6: Spike 3 — permission cards

**Files:** Create `src-tauri/src/permissions/{mod.rs,mcp.rs}`, `src-tauri/tests/spike_claude_permissions.rs`; modify `main.rs`, `claude.rs`

**Interfaces — Produces:**

- `nexum mcp-permission --socket <name>`: stdio MCP server with one tool `approve` (input `{tool_name, input, tool_use_id?}`), returns text content `{"behavior":"allow","updatedInput":<input>}` or `{"behavior":"deny","message":"Denied in Nexum"}`.
- `pub struct PermissionBridge` (in app): `pub fn start() -> Result<(PermissionBridge, String /*socket name*/), io::Error>`; requests surface as `AgentEvent::PermissionRequest`; `pub fn answer(&self, id: &str, decision: PermissionDecision)`.
- Claude spawn adds `--mcp-config <json with nexum server> --permission-prompt-tool mcp__nexum__approve` when `supports().permissions`.
- IPC: `interprocess` local socket (Unix socket / Windows named pipe), newline-delimited JSON. Library: `rmcp` (official Rust MCP SDK) — **confirm with owner**, fallback is a ~100-line hand-rolled JSON-RPC (initialize, tools/list, tools/call).

- [ ] **Step 1: Write failing test** `bridge_round_trip` (no CLI): start bridge, run the MCP side in-process against a pipe pair, call `approve` → bridge emits `PermissionRequest`, `answer(Allow)` → tool returns `behavior: allow` with input unchanged; same with `Deny`. `AlwaysAllow` returns allow (persistence is phase 1).
- [ ] **Step 2:** Implement. PASS.
- [ ] **Step 3:** `spike_claude_permissions` (`#[ignore]`): default permission mode, ask Claude to create `perm.txt`; assert a `PermissionRequest` for `Write` arrives, answer Allow, file exists; repeat with Deny, file absent. Then try the `PreToolUse` hook route (hook command `nexum hook-permission --socket …`, passed via `--settings`) with the same scenario. Record both in SPIKES §3 with the winner and why.
- [ ] **Step 4:** Commit `feat(permissions): permission bridge via MCP permission-prompt-tool`.

### Task 7: Spike 4 — two accounts and the other CLIs

**Files:** Create `src-tauri/tests/spike_accounts.rs`, `src-tauri/tests/fixtures/{gemini,codex,opencode}/*`; modify `discovery.rs::isolation_env`

- [ ] **Step 1 (owner action, guided):** Nexum creates `<app_data_dir>/accounts/spike-secondary/`; the owner runs `CLAUDE_CONFIG_DIR=<that dir> claude` in a terminal and signs in to the secondary account. Nexum never looks inside the folder.
- [ ] **Step 2:** `spike_two_claude_accounts` (`#[ignore]`): spawn default account (no env var) and secondary concurrently on two temp projects, then on the same project; both complete a turn; then confirm `claude` in a plain terminal still uses the default account (owner checks `/status`). SPIKES §4a.
- [ ] **Step 3:** Gemini (real account): find the isolation variable (candidates: `GEMINI_CLI_HOME`, `HOME` override; confirm from `--help`, docs and a test with an empty folder → CLI asks to sign in = isolated). Record `gemini -p … -o stream-json` output, redact, fixture. Test `gemini_fixture_is_line_json` (every line parses as JSON, has a `type`). SPIKES §4b.
- [ ] **Step 4:** Codex and OpenCode (no accounts): from `--help` and official docs only, record isolation (`CODEX_HOME`; OpenCode candidates `OPENCODE_CONFIG_DIR`/`XDG_CONFIG_HOME`+`XDG_DATA_HOME`) and JSON mode (`codex exec --json`, `codex app-server`; `opencode run --format json`, `opencode serve`). Record any output obtainable without sign-in (e.g. the not-signed-in error event). SPIKES §4c, clearly marked "not verified with a real account".
- [ ] **Step 5:** Fill `isolation_env` for Gemini/OpenCode with test `isolation_env_known_for_all_clients`. Commit `docs(spikes): account isolation and JSON modes for all four clients`.

### Task 8: Spike 5 — PTY + xterm.js debug screen

**Files:** Create `src-tauri/src/adapters/pty.rs`, `src-tauri/src/commands.rs`, `src/features/debug/{DebugScreen,TerminalPane,EventLog}.tsx`; modify `lib.rs`, `App.tsx`, i18n files

**Interfaces — Produces:**

- `pub struct PtyService`; `pub fn open(&self, program: &Path, args: &[OsString], cwd: &Path, env: &[(OsString, OsString)], cols: u16, rows: u16) -> Result<PtyId, AdapterError>`; `write(id, bytes)`, `resize(id, cols, rows)`, `kill(id)`; output emitted as Tauri event `pty://<id>/data` (base64 bytes), exit as `pty://<id>/exit`.
- Tauri commands: `pty_open_shell(cols, rows) -> String` (user's default shell: `$SHELL` or `COMSPEC`, never assumed bash), `pty_write`, `pty_resize`, `pty_kill`; `chat_start(project_dir) -> String`, `chat_send(id, text)`, events `chat://<id>/event` carrying `AgentEvent`.
- [ ] **Step 1: Write failing tests** `pty_echo_round_trip` (open the platform echo program — `cmd /c echo hi` on Windows, `/bin/echo hi` elsewhere — read output contains `hi`), `pty_resize_ok`, `pty_kill_ends_process` (open a long-running child, kill, exit event within 3 s). These run in CI on all three OSes (headless).
- [ ] **Step 2:** Implement with portable-pty (reader on a blocking thread → Tauri event). PASS on all three in CI.
- [ ] **Step 3:** Debug screen: left `EventLog` (start a chat in a chosen folder, send text, list `AgentEvent`s as JSON lines), right `TerminalPane` (xterm.js + fit addon, shell via `pty_open_shell`). All labels via i18n. `bun run lint` clean.
- [ ] **Step 4:** Run `bun run tauri dev`, take a screenshot showing a shell with `ls`/`dir` and a two-turn chat. Owner tests the same on the Windows PC from a CI build artifact. SPIKES §5.
- [ ] **Step 5:** Commit `feat(pty): PTY service and xterm.js debug screen`.

### Task 9: Close phase 0

- [ ] **Step 1:** Finish `docs/SPIKES.md`: a table per spike (works / does not / fallback / tested versions / OS), and a "Proposed design changes" section.
- [ ] **Step 2:** Run the full check locally: `bun run lint && bun run test && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` — all pass; CI green on the last push.
- [ ] **Step 3:** Commit `docs(spikes): phase 0 summary`, push. **Stop.** Show the owner the SPIKES summary and proposed design changes; wait for OK before phase 1.
