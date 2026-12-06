# Phase 0 spikes

Each spike answers one question from `docs/DESIGN.md` §8 with real code. For each: what works, what does not, and the fallback.

Test machine: macOS 27.2 (arm64). Windows and Linux: CI (`.github/workflows/ci.yml`) plus the owner's Windows PC where noted.

## 1. Claude Code stream-json: multi-turn and resume

**Tested with:** Claude Code 2.1.330. Code: `src-tauri/src/adapters/claude.rs`. Live test: `src-tauri/tests/spike_claude_stream.rs`. Fixtures: `src-tauri/tests/fixtures/claude/`.

| Question | Result |
|---|---|
| Several turns in one process (`-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`) | **Works.** One user message per stdin line; each turn ends with a `result` event; the process waits for the next line. |
| Streaming text | **Works.** `stream_event` → `content_block_delta` → `text_delta`. The full `assistant` message repeats the text afterwards, so the adapter ignores assistant *text* and uses its complete `tool_use` blocks for tool calls. |
| Tool calls, results, diffs | **Works.** `assistant` messages carry `tool_use` blocks; `user` messages carry `tool_result` blocks plus a `tool_use_result` object with `structuredPatch` (or `type: "create"` and the content for new files), which the adapter turns into unified diffs. |
| Resume in a new process (`--resume <session_id>`) | **Works.** `session_id` comes from `system/init`; the resumed process keeps the **same** session id and remembers the conversation. |
| Interrupt | **Works.** A stream-json `control_request` with `subtype: "interrupt"` ends the turn with `result.is_error = true`; the process stays alive and accepts the next turn. |
| Shutdown | **Works.** Closing stdin ends the CLI; the adapter kills it after 1 s if it does not exit (`tests/claude_session.rs`). |

**Findings to keep in mind**

- The CLI loads the account's own settings, hooks, plugins and skills. With a heavily customized account, the first turn of a session creates a large prompt cache (about 38k tokens here, $0.31 for a one-word reply at list price). Nexum should show cost per turn and not start sessions needlessly.
- `system/init` and `result` include personal or credential-adjacent data: home paths, the user's plugin and skill lists, hook output, and `credential_expires_at`. The adapter ignores all of it; `scripts/redact-fixture.ts` strips it from fixtures, and a test checks committed fixtures for home paths and emails.
- Child processes inherit Nexum's environment. When the CLI runs inside another Claude Code session (as during this spike), it reports that session's entrypoint. Nexum (phase 1) should pass a curated environment instead of inheriting everything.

**Fallback:** not needed. If a future CLI version breaks stream-json, the session can switch to terminal mode (`claude --resume <id>` in the PTY, spike 5).
