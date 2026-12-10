# OpenCode Chat Adapter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** OpenCode accounts get the chat view over ACP (`opencode acp`), with streaming, tool calls, permission cards, stop, resume, cost, and model and mode pills.

**Architecture:**

- `adapters/acp.rs` is a client-agnostic, newline-delimited JSON-RPC client over a child's stdio. It turns ACP `session/update`s and `session/request_permission` into `AgentEvent`s; Gemini can reuse it later.
- `adapters/opencode.rs` runs `opencode acp` with the account's `XDG_*` env, opens or loads the session, and applies the model and mode.
- `adapter_for` returns it for `ClientKind::OpenCode`.
- The frontend lets OpenCode accounts chat and fills the model and mode pills from the session's start event.

**Tech Stack:** Rust (tokio, serde_json, `spawn_tree`), React + Zustand, Vitest, `cargo test` with the `fake_cli` example.

**Spec:** `docs/superpowers/specs/2026-12-10-opencode-chat-design.md`

## Global Constraints

- Never read OpenCode's auth or credential files. `guard_credentials.rs` must still pass.
- Declare no `fs` or `terminal` client capabilities. Refuse any agent request other than `session/request_permission` with JSON-RPC error `-32601`.
- Never answer a permission on the user's behalf. Map "Allow" to `once`, "Always allow" to `always` and "Deny" to `reject`, picking by `kind` (`allow_once`, `allow_always`, `reject_once`) with a fallback to those ids.
- Fixtures are redacted: no home or tmp paths (use `/project`), no user names, and session ids replaced with `ses_fixture`.
- Every UI string goes in `en.json` and `es.json`. A header comment in every file; `///` or TSDoc on every item.
- macOS, Windows and Linux: build paths with `std::path`, and launch through `binary_name`/discovery as Claude does.

## Review Focus

1. A model error mid-session (`-32603` on `session/prompt`): the chat must show the message and end the turn, not hang (Task 2 test `model_error_ends_the_turn_with_its_message`).
2. OpenCode sends `fs/write_text_file` anyway: Nexum must refuse it, keep the turn going, and never write the file itself (Task 1 test `unknown_agent_requests_are_refused`).
3. Resuming: `session/load` replays history as updates. Nexum must not re-emit those as new text (Task 2 test `load_does_not_replay_history_as_new_events`).
4. Stop while a permission card is open: cancel must still end the turn (Task 2 test `cancel_returns_cancelled_turn_end`).
5. The OpenCode CLI is missing, or the process exits mid-turn: show `Exited` and an error, as for Claude (Task 2 test `exit_mid_turn_reports_exited`).

---

### Task 1: ACP client

**Files:**

- Create: `src-tauri/src/adapters/acp.rs`
- Modify: `src-tauri/src/adapters/mod.rs` (`pub mod acp;`), `src-tauri/examples/fake_cli.rs` (new `acp` mode)
- Test: unit tests in `acp.rs`, plus `src-tauri/tests/fixtures/opencode/acp_turn.jsonl` (redacted from the spike)

**Interfaces:**

- Produces:
  - `pub struct AcpClient`: owns the child's stdin writer and a reader task.
  - `AcpClient::start(child_stdin, child_stdout, events: mpsc::Sender<AgentEvent>) -> AcpClient`
  - `async fn request(&self, method: &str, params: Value) -> Result<Value, AcpError>`: resolves with `result`, or `AcpError::Rpc { code, message }`.
  - `async fn notify(&self, method: &str, params: Value) -> Result<(), AcpError>`
  - `async fn answer_permission(&self, request_id: &Value, option_id: &str) -> Result<(), AcpError>`
  - `pub fn map_update(update: &Value) -> Vec<AgentEvent>`: a pure function, tested on its own.
  - `pub fn permission_option(options: &Value, decision: PermissionDecision) -> Option<String>`
  - `AcpClient::set_replaying(bool)`: while true, `session/update`s are dropped (used during `session/load`).
- Event mapping (`map_update`):
  - `agent_message_chunk` → `TextDelta`.
  - `tool_call` → `ToolCall { id: toolCallId, name: title, input: rawInput }`.
  - `tool_call_update` with status `completed` or `failed` → `ToolResult { id, output: content, is_error: failed }`.
  - `usage_update` → none (the client keeps the last one for `TurnEnd`).
  - `available_commands_update`, `agent_thought_chunk`, `user_message_chunk` → none. Thinking is not shown, which matches the Claude adapter.
- Permission requests become `PermissionRequest { id: <request id as string>, tool: toolCall.title, input: toolCall.rawInput }`. The client keeps the request's `options` by id, for `permission_option`.
- `fake_cli` `acp` mode:
  - For each stdin JSON line that has a `"method"` and an `"id"`, print the fixture's next block: every line up to and including the first line with `"id"` and (`"result"` or `"error"`) and no `"method"`.
  - Stdin lines without `"method"` (responses) or without `"id"` (notifications) print nothing.
  - `FAKE_CLI_STDIN_LOG` works as in replay mode.

- [ ] **Step 1: Write the failing unit tests** in `acp.rs`:
  - `text_chunks_become_text_deltas`: `map_update(agent_message_chunk "one")` equals `[TextDelta{text:"one"}]`.
  - `tool_call_then_failed_update_maps_to_error_result`.
  - `thoughts_commands_and_user_chunks_are_dropped`: returns an empty vector.
  - `permission_option_picks_by_kind`: given the spike's options, `Allow` gives `"once"`, `AlwaysAllow` gives `"always"` and `Deny` gives `"reject"`.
  - `unknown_agent_requests_are_refused`: feed a stdout line `{"jsonrpc":"2.0","id":1,"method":"fs/write_text_file",...}` through an in-memory pipe. The client writes `{"jsonrpc":"2.0","id":1,"error":{"code":-32601,...}}` and emits no event.
  - `responses_resolve_matching_requests`: `request("initialize")` resolves when the line with the same id arrives after an unrelated notification.
- [ ] **Step 2:** Run `cd src-tauri && cargo test --lib acp`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `acp.rs` and the `fake_cli` `acp` mode. Redact the spike's plain-turn lines into `acp_turn.jsonl`.
- [ ] **Step 4:** Run `cargo test --lib acp && cargo clippy --all-targets -- -D warnings`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(adapters): client-agnostic ACP client`.

### Task 2: OpenCode adapter

**Files:**

- Create: `src-tauri/src/adapters/opencode.rs`, `src-tauri/tests/opencode_adapter.rs`, `src-tauri/tests/spike_opencode_acp.rs` (`#[ignore]`)
- Create fixtures, redacted from `acp_spike2.log`: `acp_edit_allowed.jsonl`, `acp_command_rejected.jsonl`, `acp_cancelled.jsonl`, `acp_load.jsonl`, `acp_model_error.jsonl`
- Modify: `src-tauri/src/adapters/mod.rs`, `src-tauri/src/commands.rs` (`adapter_for`), `src-tauri/src/events.rs`

**Interfaces:**

- Consumes: Task 1's `AcpClient`, `map_update` and `permission_option`.
- Produces:
  - `OpenCodeAdapter` (implements `AgentAdapter`) and `OpenCodeSession` (implements `AgentSession`).
  - `SessionStarted` gains `#[serde(default)] models: Vec<String>` and `#[serde(default)] modes: Vec<String>`, filled from `configOptions` (`id == "model"` and `id == "mode"`, from `options[].value`). `model` is the current model value.
- `spawn`:
  - Run `opencode acp` in `project_dir` with `account_env(OpenCode)` via `spawn_tree`, then send `initialize {protocolVersion:1, clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false}}`.
  - If `options.resume` is set: `set_replaying(true)`, then `session/load`, then `set_replaying(false)`. Otherwise `session/new {cwd, mcpServers:[]}`.
  - Then, for `options.model` and `options.permission_mode` (used for OpenCode's mode: `build` or `plan`): `session/set_config_option {sessionId, configId, value}`. Confirm the method name live (spike test). If OpenCode answers `-32601`, emit `Error`, but keep the session.
  - Emit `SessionStarted { cli_session_id: sessionId, model, models, modes, commands: <from available_commands_update>, skills: [] }`.
- `send_message`: spawn a task that runs `session/prompt {sessionId, prompt:[{type:"text",text}]}`. On the result:
  - emit `TurnEnd { cost_usd: last usage_update cost.amount, is_error: false, context_tokens: last used, context_window: last size, duration_ms: measured }`.
  - On `AcpError::Rpc`: emit `Error{message}`, then `TurnEnd{is_error:true,..}`.
  - `stopReason: "cancelled"` is a normal `TurnEnd`.
- `answer_permission`: `permission_option`, then `answer_permission`.
- `interrupt`: `notify("session/cancel", {sessionId})`.
- `shutdown`: kill the tree, the same as `ClaudeSession`.
- `usage()`: always `None`.
- `one_shot`: `opencode run --format json <prompt>` with `stdin`; join the `text` events' `part.text`. Use the existing `turn1.jsonl` fixture.
- `supports()`: `{chat: true, permissions: true, usage: false, resume: true, terminal_only: false}`.
- `interactive()`: unchanged behaviour for the CLI view (`opencode`, plus `--session <id>` when resuming).

- [ ] **Step 1: Write the failing integration tests** in `tests/opencode_adapter.rs` (fake CLI, `acp` mode):
  - `plain_turn_streams_text_and_ends_with_cost`: the events include `TextDelta "one"`, then `TurnEnd { is_error: false, cost_usd: Some(0.0) }`.
  - `allowed_edit_answers_once`: a `PermissionRequest` arrives; `answer_permission(Allow)` writes `"optionId":"once"` to stdin; a `ToolResult { is_error: false }` follows.
  - `rejected_command_ends_failed`: `answer_permission(Deny)` writes `"reject"`, and the `ToolResult` has `is_error: true`.
  - `cancel_returns_cancelled_turn_end`: `interrupt()` writes `session/cancel`, and a `TurnEnd` follows.
  - `load_does_not_replay_history_as_new_events`: spawn with `resume: Some("ses_fixture")`. The stdin log has `session/load`, and no `TextDelta` is emitted before the first prompt.
  - `model_error_ends_the_turn_with_its_message`: the events are `Error` containing "Model is unavailable", then `TurnEnd { is_error: true }`.
  - `exit_mid_turn_reports_exited`: `FAKE_CLI_MODE=crash` emits `Exited`.
  - `session_started_lists_models_and_modes`: `modes == ["build","plan"]`, and `models` contains `"opencode/big-pickle"`.
  - `one_shot_joins_text_parts`.
- [ ] **Step 2:** Run `cargo test --test opencode_adapter`. Expected: FAIL.
- [ ] **Step 3:** Implement the adapter, the `adapter_for` arm, the new `SessionStarted` fields, and the fixtures.
- [ ] **Step 4:** Run `cargo test && cargo clippy --all-targets -- -D warnings && cargo fmt --check`. Expected: PASS, with `guard_credentials` green.
- [ ] **Step 5:** Run the live check: `cargo test --test spike_opencode_acp -- --ignored`, with the free model (no account). Expected: PASS. It checks the `session/set_config_option` name. Record a ruling if the method differs.
- [ ] **Step 6:** Commit `feat(adapters): OpenCode chat over ACP`.

### Task 3: OpenCode chats in the app

**Files:**

- Modify: `src/stores/app.ts` (`chatAccounts`, remember models and modes per account), `src/features/chat/Composer.tsx`, `src/features/compare/CompareDialog.tsx` and `src/features/chat/HandOff.tsx` (stay Claude-only), `src/lib/api.ts` (event type), `src/i18n/en.json`, `src/i18n/es.json`
- Test: `src/stores/app.test.ts`, `src/features/chat/Composer.test.tsx`, `src/features/compare/Compare.test.tsx`

**Interfaces:**

- Consumes: Task 2's `session_started.models` and `.modes`.
- Produces:
  - `chatAccounts(accounts)` returns Claude and OpenCode accounts.
  - New `claudeAccounts(accounts)`, used by Compare and Hand off.
  - Store field `cliOptions: Record<accountId, { models: string[]; modes: string[] }>`, filled where `rememberCommands` runs.

- [ ] **Step 1: Write the failing tests:**
  - `chatAccounts lets OpenCode accounts chat`; `claudeAccounts keeps Compare and Hand off to Claude`.
  - Composer, with an OpenCode account and `cliOptions` `{models:["opencode/big-pickle","opencode/beam-free"], modes:["build","plan"]}`:
    - the model pill lists both models plus "Default model";
    - the mode pill lists "Build" and "Plan";
    - there is no effort pill and no "Ask before edits" pill.
  - The store remembers `models` and `modes` from a `session_started` event per account.
  - Compare with one Claude and one OpenCode account keeps "Needs two signed-in Claude accounts".
- [ ] **Step 2:** Run `bunx vitest run src/stores src/features/chat src/features/compare`. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - The mode pill sends its value through `onOptions({ permissionMode })`. The value is stored in the session's `permission_mode` and is read by the adapter as OpenCode's mode.
  - Model labels show the model name after `opencode/`.
  - Strings: `chat.options.opencodeMode` "Mode", `chat.options.build` "Build", `chat.options.plan` "Plan". Spanish: "Modo", "Construir", "Planificar".
- [ ] **Step 4:** Run `bun run lint && bun run test`. Expected: PASS.
- [ ] **Step 5:** Run the app check: in a debug build, add an OpenCode account (no sign-in needed for free models), start a chat, send "Reply with exactly: one", and see the reply and the cost footer. Screenshot it, in English and in Spanish.
- [ ] **Step 6:** Commit `feat(chat): OpenCode accounts in the chat view, with model and mode pills`.
