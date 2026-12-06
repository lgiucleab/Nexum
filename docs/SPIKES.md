# Phase 0 spikes

Each spike answers one question from `docs/DESIGN.md` §8 with real code. For each: what works, what does not, and the fallback.

Test machine: macOS 27.2 (arm64). Windows and Linux: CI (`.github/workflows/ci.yml`) plus the owner's Windows PC where noted.

## Summary

| #   | Question                                   | Result                                                                                          | Route chosen                                                                            | Fallback                                                       |
| --- | ------------------------------------------ | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 1   | Claude Code multi-turn chat and `--resume` | Works                                                                                           | stream-json on stdin/stdout, one process per session                                    | Terminal mode (`claude --resume <id>` in the PTY)              |
| 2   | Five-hour and seven-day limits             | Works (after each turn)                                                                         | `rate_limit_event` in stream-json                                                       | Per-account statusline command (terminal mode only), not built |
| 3   | Permission cards in chat mode              | Works                                                                                           | `--permission-prompt-tool stdio` (control requests on the same pipe)                    | MCP permission tool (verified)                                 |
| 4   | Several accounts at once; other CLIs       | Works for Claude (two real accounts, same and different projects). Isolation found for all four | `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, four `XDG_*` folders for OpenCode | —                                                              |
| 5   | PTY + xterm.js on three OSes               | Works on macOS; CI runs the PTY tests on Windows and Linux                                      | portable-pty (ConPTY on Windows)                                                        | —                                                              |

Not verified: Codex conversations (no account); Gemini conversations (Google refuses personal logins for Gemini CLI); manual terminal check on the owner's Windows PC.

## 1. Claude Code stream-json: multi-turn and resume

**Tested with:** Claude Code 2.1.330. Code: `src-tauri/src/adapters/claude.rs`. Live test: `src-tauri/tests/spike_claude_stream.rs`. Fixtures: `src-tauri/tests/fixtures/claude/`.

| Question                                                                                                                        | Result                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Several turns in one process (`-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`) | **Works.** One user message per stdin line; each turn ends with a `result` event; the process waits for the next line.                                                                                                                                      |
| Streaming text                                                                                                                  | **Works.** `stream_event` → `content_block_delta` → `text_delta`. The full `assistant` message repeats the text afterwards, so the adapter ignores assistant _text_ and uses its complete `tool_use` blocks for tool calls.                                 |
| Tool calls, results, diffs                                                                                                      | **Works.** `assistant` messages carry `tool_use` blocks; `user` messages carry `tool_result` blocks plus a `tool_use_result` object with `structuredPatch` (or `type: "create"` and the content for new files), which the adapter turns into unified diffs. |
| Resume in a new process (`--resume <session_id>`)                                                                               | **Works.** `session_id` comes from `system/init`; the resumed process keeps the **same** session id and remembers the conversation.                                                                                                                         |
| Interrupt                                                                                                                       | **Works.** A stream-json `control_request` with `subtype: "interrupt"` ends the turn with `result.is_error = true`; the process stays alive and accepts the next turn.                                                                                      |
| Shutdown                                                                                                                        | **Works.** Closing stdin ends the CLI; the adapter kills it after 1 s if it does not exit (`tests/claude_session.rs`).                                                                                                                                      |

**Findings to keep in mind**

- The CLI loads the account's own settings, hooks, plugins and skills. With a heavily customized account, the first turn of a session creates a large prompt cache (about 38k tokens here, $0.31 for a one-word reply at list price). Nexum should show cost per turn and not start sessions needlessly.
- `system/init` and `result` include personal or credential-adjacent data: home paths, the user's plugin and skill lists, hook output, and `credential_expires_at`. The adapter ignores all of it; `scripts/redact-fixture.ts` strips it from fixtures, and a test checks committed fixtures for home paths and emails.
- Child processes inherit Nexum's environment. When the CLI runs inside another Claude Code session (as during this spike), it reports that session's entrypoint. Nexum (phase 1) should pass a curated environment instead of inheriting everything.

**Fallback:** not needed. If a future CLI version breaks stream-json, the session can switch to terminal mode (`claude --resume <id>` in the PTY, spike 5).

## 2. Usage limits (five-hour and seven-day windows)

**Tested with:** Claude Code 2.1.330 on a subscription account. Code: `usage_from_rate_limit` in `src-tauri/src/adapters/claude.rs`; tests `parses_rate_limits`, `rate_limits_tolerate_missing_windows`.

| Question                                     | Result                                                                                                                                                                                                                                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does limits data arrive in stream-json mode? | **Yes.** A `rate_limit_event` arrives after each turn, with `rate_limit_info.unifiedWindows.five_hour` and `.seven_day`, each with `utilization` (0–1) and `resetsAt` (Unix seconds). The adapter maps them to `UsageInfo` (percent + UTC time) and caches the latest value per session. |
| Does it need credentials?                    | **No.** It is part of the CLI's normal output.                                                                                                                                                                                                                                           |
| Extra fields                                 | `status` (`allowed`, `allowed_warning`, …), `rateLimitType` (which window triggered the warning) and overage flags. Not used yet; useful for the phase 4 limits screen and the phase 7 queue ("limit reached").                                                                          |

**Limits of this route**

- The event only arrives when a turn runs. An idle account has no fresh data; Nexum shows the last snapshot with its age (stored in `usage_snapshots`, phase 1).
- Verified on a subscription login only. Accounts that use other billing may not send the event (the parser accepts missing windows).

**Fallback (not needed now, not built):** a per-account statusline command passed with `--settings` (so the account's settings file is never edited) that writes the JSON the CLI pipes to it into a file Nexum watches. It only runs in interactive (terminal) mode, so it would serve terminal sessions if a future CLI version drops `rate_limit_event`.

## 3. Permission cards in chat mode

**Tested with:** Claude Code 2.1.330. Code: `parse_line`, `encode_permission_response` and `ClaudeSession::answer_permission` in `src-tauri/src/adapters/claude.rs`. Tests: `parses_permission_request`, `permission_responses_match_cli_protocol`, `tests/claude_session.rs::answer_permission_writes_control_response`. Live test: `tests/spike_claude_permissions.rs`.

Three routes were tried with the same scenario (default permission mode, "create perm.txt"):

| Route                                                                                             | Result                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. `--permission-prompt-tool stdio`** (the protocol the official Agent SDK uses)                | **Works; chosen.** The CLI writes a `control_request` with `subtype: "can_use_tool"` (tool name, input, `tool_use_id`, suggestions) to stdout and waits. Nexum answers with a `control_response` on stdin: `allow` + `updatedInput`, or `deny` + a message. Allow → file created; deny → no file, and the agent tells the user it was blocked. |
| B. `--permission-prompt-tool mcp__nexum__approve` + a local stdio MCP server (route in PROMPT.md) | **Works** (checked with a throwaway server): the CLI starts the server from `--mcp-config` and calls the `approve` tool, whose text result is the same `allow`/`deny` JSON.                                                                                                                                                                    |
| C. `PreToolUse` hook passed with `--settings`                                                     | **Works for blocking only.** The hook sees the call and can deny it, but needs a matcher per tool, and when `Write` was blocked the agent tried the shell instead. Not a good fit for interactive cards.                                                                                                                                       |
| `--permission-prompts host` alone                                                                 | Not enough: without `--permission-prompt-tool stdio` no request reaches the host and prompts are denied.                                                                                                                                                                                                                                       |

**Why A over B:** same result with far less machinery. B needs a second process per session (Nexum started again as an MCP server), plus a socket or named pipe back to the app, plus two crates (`rmcp`, `interprocess`), and a bridge to test on three OSes. A uses the pipe Nexum already has, so it is the same on macOS, Windows and Linux. **This is a change to the planned design; see "Proposed design changes".**

**Risk and fallback:** `stdio` is not listed in `claude --help` (it is the Agent SDK's own protocol, so it changes only with the SDK). If a CLI release breaks it, route B is the documented fallback and was verified to work.

**"Always allow":** the CLI's suggestions (`permission_suggestions`, e.g. "set mode acceptEdits for this session") are not applied. As decided, Nexum keeps its own per-project rules (phase 1) and answers `allow` to the CLI; nothing is written into the account's settings.

## 4. Several accounts at once, and the other CLIs

**Tested with:** Claude Code 2.1.330, Codex CLI 0.174.0, Gemini CLI 0.72.0, OpenCode 1.19.6. Code: `isolation_env` in `src-tauri/src/adapters/discovery.rs`. Live test: `src-tauri/tests/spike_accounts.rs`. Fixtures: `src-tauri/tests/fixtures/{opencode,codex}/`.

### 4a. Two Claude accounts at the same time

| Question                                                                                                                         | Result                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Default login (`~/.claude`, no variable) + a second account (`CLAUDE_CONFIG_DIR=<Nexum folder>`) running at once on two projects | **Works.** Both answered; their rate limits differ (31 % / 54 % vs 0 % / 34 %, different reset times), which shows they are different accounts.        |
| Both accounts at once in the **same** folder                                                                                     | **Works** at the CLI level (phase 1 adds a worktree per session so they do not edit the same files).                                                   |
| Default login still signed in afterwards                                                                                         | **Yes** (`claude auth status`).                                                                                                                        |
| Sign-in                                                                                                                          | `CLAUDE_CONFIG_DIR=<dir> claude auth login` in a terminal: the CLI opens the browser and stores the login itself. Nexum never looks inside the folder. |
| Account status without touching credentials                                                                                      | `claude auth status --json` (with the account's variable) returns `loggedIn`, `authMethod`, `configDirectory`. This is the status source for phase 1.  |

Note: the CLI also prints third-party warnings on stderr (here an MCP SDK notice from the default account's own MCP setup). Phase 1 should show stderr as low-key warnings, not as session errors.

### 4b–c. Isolation and JSON mode per client

| Client      | Isolation                                                                                       | How it was checked                                                                                                                                                                                              | JSON mode                                                                                                                                    | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `CLAUDE_CONFIG_DIR`                                                                             | Two real accounts (4a)                                                                                                                                                                                          | `-p --input-format stream-json --output-format stream-json`: multi-turn on stdin, permissions over stdio                                     | Full chat adapter (spikes 1–3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Codex CLI   | `CODEX_HOME`                                                                                    | Empty folder → `codex login status` says "Not logged in"; every file Codex wrote (state, sessions, logs) went into that folder                                                                                  | `codex exec --json` (one process per message; `thread.started`, `turn.started`, `error`, …)                                                  | **No account available: real conversation not verified.** `codex exec` rejects every approval request, so permission cards need `codex app-server` (JSON-RPC over stdio), to check in a later phase.                                                                                                                                                                                                                                                                                                                                                                                                            |
| Gemini CLI  | `GEMINI_CLI_HOME` (used as Gemini's home: config in `<dir>/.gemini`)                            | Empty folder → asks for an auth method; files land in `<dir>/.gemini`                                                                                                                                           | `gemini -p … -o stream-json`                                                                                                                 | Isolation verified with the owner's real sign-in (signed-in folder passes auth, empty folder does not). **But Google's server refused the account: "This client is no longer supported for Gemini Code Assist for individuals… migrate to the Antigravity suite".** So no conversation could be recorded. Headless runs also need `--skip-trust` or a folder trusted in Gemini, which Nexum must ask the user about. **Owner's decision (2026-12-06): keep Gemini, marked "limited"**: supported for Workspace/Vertex sign-ins, with a clear note in the app that personal Google logins are refused by Google. |
| OpenCode    | `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` under the account folder | `opencode debug paths` moves all folders; `opencode providers list` shows the credentials file inside the account folder. `OPENCODE_CONFIG_DIR` alone does **not** move the login (it lives in the data folder) | `opencode run --format json` (one process per message; `step_start`, `text`, `step_finish` with tokens and cost); `--session <id>` continues | **Verified live without an account** using a free OpenCode model. The XDG variables also reach tools the agent runs (git, etc.); acceptable, to watch. Windows support for XDG variables to be confirmed.                                                                                                                                                                                                                                                                                                                                                                                                       |

## 5. PTY with portable-pty and xterm.js

**Tested with:** portable-pty 0.9, @xterm/xterm 6. Code: `src-tauri/src/adapters/pty.rs`, Tauri commands in `src-tauri/src/commands.rs`, view in `src/features/debug/TerminalPane.tsx`. Tests: `pty_echo_round_trip`, `pty_write_reaches_program`, `pty_resize_ok`, `pty_kill_ends_process` (run in CI on all three OSes).

| Platform | Result                                                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------------------------- |
| macOS    | **Works.** The user's shell (`$SHELL`) runs in the debug screen; typing, output, colors and resizing work.                 |
| Linux    | See CI: the PTY tests run headless on `ubuntu-22.04`.                                                                      |
| Windows  | See CI: the PTY tests run on `windows-latest` (ConPTY). Manual check on the owner's Windows PC with a CI build is pending. |

**Design notes**

- Output goes to the frontend through a Tauri `Channel` passed into `pty_open_shell`, so nothing is lost between starting the shell and subscribing. Bytes are base64-encoded because a chunk can end mid UTF-8 character; xterm.js reassembles raw bytes.
- On Windows, ConPTY keeps the output pipe open until the pseudo-console is closed, even after the program exits. The service closes it 250 ms after the child exits (Windows only) so the reader drains and reports the exit.
- The shell is `$SHELL` (macOS/Linux) or `%COMSPEC%` (Windows), never an assumed bash. Phase 1 lets the user choose (e.g. PowerShell).

## Sync

### Seeded ML-KEM-768 key pair

**Result: works, with the RustCrypto `ml-kem` crate (0.3.4).** aws-lc-rs 1.19 only has `kem::DecapsulationKey::generate` (random); it has no way to build a key from a seed. `ml_kem::DecapsulationKey::<MlKem768>::from_seed(seed)` takes the 64-byte seed (FIPS 203 `d || z`). Test `src-tauri/tests/spike_mlkem_seed.rs`: the same 64-byte seed twice gives identical 1184-byte public keys, and a seed that differs in one bit gives a different key (passes). `ml-kem` is therefore the dependency to add (it is a dev-dependency for now, together with `aws-lc-rs`, which the auth spike uses for SHA-256). The crate has not been independently audited; keep that in mind for the sync design.

### Clerk token in Supabase

**Status: written, awaiting the owner's Clerk and Supabase projects (not run).** `src-tauri/tests/spike_sync_auth.rs` (`#[ignore]`) prints a Clerk PKCE sign-in URL, catches the redirect on `127.0.0.1:<random port>/callback`, exchanges the code, then calls Supabase (since Task 6: an empty `rpc/sync_push`, which changes no synced data, and a select on `users_state` from `supabase/migrations/0002_sync.sql`, which replaced the spike table; RLS on `auth.jwt()->>'sub'`) with (a) the OAuth access token and (b) a Native API session token (`/v1/client/sessions/<id>/tokens`, needs the optional session id and client JWT variables). It skips when `NEXUM_SYNC_TEST_*` variables are missing. Expected: at least one kind gives an insert plus a select that returns only the owner's row.

Ruling already made: the client defaults to Clerk session tokens (Supabase's documented Clerk third-party auth path).

**Plan B if neither token kind works:** an Edge Function that receives a Clerk token, verifies it against Clerk's JWKS (issuer and expiry checked), and mints a 10-minute Supabase JWT whose `sub` is the Clerk user id. The client calls it before sync and refreshes when the JWT expires. This function would become part of Task 6.

## Proposed design changes

For the owner's OK before phase 1. Each item says what changes in `docs/DESIGN.md`.

1. **Permissions over the CLI's own pipe, not an MCP server.** Claude Code sends `can_use_tool` requests on stdout with `--permission-prompt-tool stdio`; Nexum answers on stdin. This removes the planned `permissions/` bridge, the `nexum mcp-permission` mode, the local socket / named pipe, and the `rmcp` and `interprocess` crates. The MCP route stays documented as the fallback. (DESIGN §5, §6 "Local IPC", §7 `permissions/`.)
2. **Sign-in and status through the CLI's auth commands.** Sign-in runs `claude auth login` with the account's variable in the built-in terminal; status comes from `claude auth status --json` (`loggedIn`, `authMethod`). (DESIGN §6 "Sign-in status".)
3. **Isolation is a set of variables per client**, not one: OpenCode needs `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME`; Gemini uses `GEMINI_CLI_HOME` as its home. (DESIGN §7 AgentAdapter.)
4. **Usage data is per turn.** Limits only arrive when a turn runs, so the limits screen shows each account's last snapshot with its age. `rate_limit_event` also carries a `status` (e.g. `allowed_warning`) worth storing for the phase 7 queue. (DESIGN §7 `usage_snapshots`: add `status`.)
5. **Curated child environment.** CLIs get a controlled set of environment variables instead of everything Nexum inherited, so the parent's variables (seen in spike 1) never leak into sessions. (New, DESIGN §7 adapters.)
6. **Two styles of session behind the same trait.** Claude keeps one process per session; Codex (`exec --json`) and OpenCode (`run --format json`) start one process per message and continue with a session id. `AgentSession` hides the difference. Codex permission cards need `codex app-server` later. (DESIGN §7.)
7. **Gemini is a limited client** (owner's decision): supported for Workspace/Vertex sign-ins, with a note that Google refuses personal logins; Nexum asks before trusting a folder for Gemini (`--skip-trust` only after the user agrees). (DESIGN §3, §6.)
8. **stderr is shown as warnings, not errors**, because CLIs print third-party notices there. (DESIGN §7 events.)
9. **Cost per turn is visible.** A heavily customized account can cost about $0.30 for a one-word first turn (prompt cache creation), so sessions should show cost and not be started needlessly. (Phase 1 chat UI.)
10. **Trait split** (already noted in the plan): `AgentAdapter` (spawn, supports) and `AgentSession` (send, permissions, usage, interrupt, shutdown). All spec operations are kept.
11. **Default shell is configurable** (PowerShell on Windows, for example); phase 0 uses `$SHELL` / `%COMSPEC%`.
