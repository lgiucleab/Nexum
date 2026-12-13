# Background limits reading

**Status:** approved by the owner on 2026-12-13 ("Read /usage in background").

## Why

Claude's limits only reach Nexum at the end of a reply (`rate_limit_event`). When the owner
is not chatting, the rail, the Limits screen and the usage meter go stale. The owner wants
them to update on their own.

## Approaches

1. **Read the CLI's own `/usage` screen in the background** (picked by the owner). Nexum
   starts the official `claude` CLI out of sight, types `/usage`, reads the percentages and
   closes it. No usage is spent and Nexum never touches a credential: the CLI signs itself in.
   Risk: if Anthropic changes that screen, the parser stops matching until it is updated.
2. Only refresh on replies (today). No new code. Stale between chats.
3. Send a tiny prompt on a schedule. Simple, but every ping spends the limit it measures.

## Design

- **What runs:** `claude --safe-mode` (no hooks, plugins, MCP servers, CLAUDE.md or skills, so
  nothing of the user's runs) in a PTY of 120×40, with the account's `CLAUDE_CONFIG_DIR` when
  it has one, exactly as chat sessions set it.
- **Where it runs:** the folder of the account's most recently used project that exists on
  this device. A folder the CLI has not been trusted in shows its "Accessing workspace" safety
  check. Nexum never answers it: it sees the check, stops the CLI and skips that account
  until the next round. No project folder: skip.
- **What it types:** after the prompt is ready (or after about 6 s), `/usage` then Enter;
  it reads until both percentages are found or 15 s pass, then Esc, Ctrl-C twice, and kills
  the process if it is still alive. One probe runs at a time.
- **What it reads:** the first `N%` after "Current session" is the five-hour window, and the
  first `N%` after "Current week (all models)" is the weekly window. The reset times on that
  screen are local, formatted text; Nexum keeps the previous reading's reset time while that
  time is still in the future (shortcut: no reset time for a window until a reply reports one).
- **When:** every 5 minutes while the app is open, for each Claude account that is signed in.
  An account whose latest reading is under 5 minutes old (from a reply or a probe) is skipped.
- **Where it goes:** stored as a normal usage snapshot (status `probe`), so the rail, the
  meter and the Limits screen show it with no UI change, and the frontend is told so it
  re-reads that account's latest snapshot.
- **Tests:** the parser against the recorded, redacted screen
  `src-tauri/tests/fixtures/claude/usage_screen.txt`; the trust-check detection; the
  skip rules (fresh reading, no folder, signed out); the carried-forward reset time.

## Not in scope

Codex, Gemini and OpenCode have no limits screen Nexum reads today. A setting to turn the
probe off or change its interval (5 minutes is my call).
