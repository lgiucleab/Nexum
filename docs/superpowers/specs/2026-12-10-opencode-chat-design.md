# OpenCode chat adapter (ACP)

Status: draft for owner approval (2026-12-10).

## Intent

People who use more than one CLI should get the same chat view for every one of them. Today only Claude Code has a chat adapter; OpenCode accounts only run in the terminal (CLI) view. This adds a chat adapter for OpenCode. It uses ACP, the Agent Client Protocol, which Gemini CLI also speaks, so the protocol part can be reused when Gemini's turn comes.

## Goals

- OpenCode accounts can start chat sessions in the chat view, exactly as Claude accounts do:
  - streamed replies;
  - tool calls with their results;
  - permission cards (Allow once / Always allow / Deny);
  - stop;
  - continuing a past session after a restart;
  - a cost and token footer per turn;
  - the context meter.
- The composer's model pill lists the models OpenCode reports for that account, including the free ones. A mode pill offers OpenCode's own modes, "build" and "plan".
- Account isolation stays as it is (the four `XDG_*` folders per account). Nexum never reads OpenCode's credential or auth files.

## Non-goals

- Gemini and Codex chat. Gemini comes next, reusing the ACP client; Codex needs its own protocol.
- Five-hour or weekly limit rings for OpenCode accounts. OpenCode has no such limits; it reports cost instead.
- Compare and Hand off with OpenCode accounts. Both stay Claude-only until a follow-up.
- Images and file attachments in the prompt. The `@` file picker inserts paths as text, as it does today.

## Anti-goals

- Never answer a permission request on the user's behalf. "Always allow" is passed to OpenCode, which remembers it in its own config, not Nexum's rules.
- Never let OpenCode use Nexum to read or write files. Nexum declares no file-system or terminal capability and refuses any `fs/*` or `terminal/*` request with "method not found"; OpenCode then does the work itself, inside its own permission rules.

## Spike results (2026-12-10, OpenCode 1.19.6, free model `opencode/big-pickle`, no account)

- Each line is one JSON-RPC 2.0 message, over the stdin and stdout of `opencode acp`, run in the project folder with the account's `XDG_*` variables. One process holds the whole conversation.
- Startup:
  - `initialize` reports `loadSession: true` and `promptCapabilities.image`.
  - `session/new {cwd, mcpServers: []}` returns `sessionId` and `configOptions`: `model` (a select with every model the account can use; 12 with no account) and `mode` (`build` or `plan`).
- A turn:
  - `session/prompt` streams `session/update` notifications, then returns `{stopReason: "end_turn" | "cancelled", usage: {inputTokens, outputTokens, totalTokens, thoughtTokens?, cachedReadTokens?}}`.
  - The update kinds seen: `agent_message_chunk`, `agent_thought_chunk` (thinking), `tool_call`, `tool_call_update` (status `pending`, `in_progress`, `completed` or `failed`, with `content` text and `locations`), `usage_update {used, size, cost: {amount, currency}}`, `available_commands_update` (slash commands), and `user_message_chunk` (only while loading history).
- Permissions:
  - The agent sends the request `session/request_permission {toolCall, options}` with three options: `once` (allow_once), `always` (allow_always) and `reject` (reject_once).
  - The client answers `{outcome: {outcome: "selected", optionId}}`. A rejected tool ends as `tool_call_update` with status `failed`.
- Stop: the notification `session/cancel` ends the turn, and the prompt returns with `stopReason: "cancelled"`.
- Resume: a new process, then `initialize`, then `session/load {sessionId, cwd, mcpServers}` replays the history as `user_message_chunk` and `agent_message_chunk` updates, then returns. The next prompt remembers the earlier turns.
- Failures: a model error comes back as a JSON-RPC error on the prompt, for example `-32603` "Upstream request failed: Model is unavailable."
- Seen once:
  - OpenCode sent `fs/write_text_file` even though the client declared no file-system capability. It then wrote the file itself anyway.
  - After a load, OpenCode replayed earlier prompts that had failed.
- The slash-command list includes skills from the user's global folders (for example `~/.claude/skills`), even with isolated `XDG_*` folders. It's harmless, but it means OpenCode reads those folders.

## Approaches considered

1. **ACP via `opencode acp` (chosen by the owner).** One long-lived process, streamed events, permission requests, resume, and reusable for Gemini.
2. **`opencode run --format json`, one process per message.** Already recorded and simpler, but it has no permission cards, so edits and commands would follow OpenCode's own config unasked.
3. **`opencode serve`, an HTTP server with SSE.** Complete, but Nexum would have to run and secure a server on a port for each account. Rejected.

## Design

### Backend

- `adapters/acp.rs`: a small, client-agnostic ACP client over a child process's stdio.
  - Newline-delimited JSON-RPC.
  - Request ids, with pending replies matched by id.
  - Notifications become `AgentEvent`s.
  - Agent requests are routed: `session/request_permission` becomes `PermissionRequest`; anything else is refused with `-32601`.
  - This is the part Gemini reuses.
- `adapters/opencode.rs`:
  - `OpenCodeAdapter` implements `AgentAdapter`; `OpenCodeSession` implements `AgentSession`.
  - `spawn` runs `opencode acp` in the project folder with `account_env(OpenCode)`, then sends `initialize`.
  - It sends `session/new`, or `session/load` when a stored session id exists.
  - It applies the chosen model and mode with `session/set_config_option`. The builder confirms the exact method name against OpenCode 1.19.6 and records it in the fixtures.
  - The CLI session id is stored in `sessions.cli_session_id`, as Claude's is.
- Event mapping onto the existing `AgentEvent`s:

  | ACP                              | `AgentEvent`                                                                |
  | -------------------------------- | --------------------------------------------------------------------------- |
  | `agent_message_chunk`            | `TextDelta`                                                                 |
  | `agent_thought_chunk`            | `Thinking` (or dropped, if there is no such event)                          |
  | `tool_call` / `tool_call_update` | `ToolUse` / `ToolResult` (`failed` maps to `is_error`)                      |
  | `usage_update`                   | context use (`used` / `size`)                                               |
  | prompt result                    | `TurnEnd` (cost from the last `usage_update`, error when the prompt failed) |
  | JSON-RPC error                   | `Error` with its message, then `TurnEnd { is_error: true }`                 |
  - During `session/load`, the replayed history is not re-emitted. Nexum already stores its own history.

- Permissions:
  - "Allow" maps to `once`, "Always allow" to `always`, "Deny" to `reject`.
  - Nexum's own "always allow" rules don't apply to OpenCode, because OpenCode keeps its own.
- Stop maps to `session/cancel`. Shutdown kills the process tree, like Claude's.
- `one_shot` (used by Hand off summaries and commit messages): `opencode run --format json` with the prompt, returning the joined `text` parts. The two-turn recording already exists.
- Capabilities: `chat`, `permissions` and `resume` are true; `usage` is false (no limit windows); `terminal_only` is false.

### Frontend

- `chatAccounts()` lets OpenCode accounts through. Compare and Hand off keep filtering to Claude.
- Composer:
  - The model and mode pills take their choices from the session's `configOptions`. Nexum stores them per session, the same way as Claude's model and effort.
  - The effort pill is hidden for OpenCode.
  - The permission-mode pill is hidden too: OpenCode's permission rules live in its own config, and its "plan" mode covers read-only work.
- The turn footer shows cost and tokens as it does for Claude. It shows no limit percent.
- All new strings go in `en.json` and `es.json`.

### Tests

- Recorded fixtures, redacted: no home paths, no user names, and session ids replaced. They go in `src-tauri/tests/fixtures/opencode/acp_*.jsonl` and cover:
  - a plain turn;
  - an allowed edit;
  - a rejected command;
  - a cancelled turn;
  - a load and resume;
  - a model error.
- The adapter is tested against them through the fake CLI's replay mode, as Claude's is.
- A live spike test `spike_opencode_acp.rs` (`#[ignore]`) runs the free model.

## Left to the builder

- Exact `AgentEvent` names, and whether thinking is shown. Follow what the Claude adapter does with thinking.
- How the model and mode lists reach the frontend, for example a field on the session, or an event at spawn.
- The `session/set_config_option` method name, and what happens if it's missing in 1.19.6. Fallback: start the session with `--model`, if `opencode acp` accepts it.
