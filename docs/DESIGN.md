# Nexum design

Status: ready for approval (2026-12-06). Source: `PROMPT.md`, plus the decisions taken in the planning conversation (marked **Decided**). Calls made by the lead engineer that the owner has not explicitly approved are marked **Engineer's call**.

## 1. Intent

Nexum is an open source (AGPL-3.0) desktop app for coding with several AI coding clients and several accounts at once, from one interface. It does not talk to any model provider itself: it launches the official CLIs the user already has installed (Claude Code, Codex CLI, Gemini CLI, OpenCode) as child processes and presents them as a chat, an IDE or a terminal.

The why: people who pay for more than one plan or more than one account today juggle terminals, config folders and sign-ins by hand. Nexum makes "two accounts, two projects, at the same time, without signing out" a normal thing, and does it without ever handling a credential.

## 2. Rules that are never broken

1. No provider APIs and no API keys. Only the official CLIs the user has installed.
2. Never read, copy, move or send credentials or tokens. Sign-in is always done by the official CLI, in the built-in terminal.
3. Switching accounts is always manual. No automatic account rotation when a limit is reached.
4. macOS, Windows and Linux from the first commit: paths through `std::path`, nothing that assumes bash, CI that builds on all three.
5. English and Spanish interface from the first component: no hard-coded strings, everything in i18n files.
6. Everything written in the repository is in English, except the Spanish translation file (and `README.es.md`).

## 3. Goals, non-goals, anti-goals

**Goals (phase 0 + 1)**

- Prove, with real code, that each CLI can be driven the way Nexum needs (phase 0, recorded in `docs/SPIKES.md`).
- Two Claude Code accounts working at once on two projects, and on the same project, without signing out of either (phase 1 acceptance criterion).

**Non-goals for now**

- Phases 2–5 (IDE mode, limits dashboard, review, cross-account, queue). Only their extension points are left ready.
- Ollama / local models. **Decided:** not implemented now. Noted for later as a "local backend" attached to an OpenCode/Codex/Claude account.
- Paid features (mobile relay, cloud sync, advanced history).

**Anti-goals (a failure even if it works)**

- Any code path that opens, parses or copies a credential file, keychain entry or token.
- Automatic account switching when a limit is hit.
- A feature that only works on one OS.

## 4. Constraints and environment facts

- Dev machine: macOS arm64. Windows is checked by CI plus the owner's Windows PC; Linux by CI only. **Decided.**
- Installed CLIs on the dev machine (2026-12-06): Claude Code 2.1.330, Codex CLI 0.174.0, Gemini CLI 0.72.0, OpenCode 1.19.6. The last three were installed globally with bun into `~/.bun/bin`, which is **not on the default PATH**. Consequence: Nexum needs CLI discovery beyond `PATH` (common install folders plus a user-set path per client).
- The owner has two Claude accounts available for testing.

## 5. Approaches considered

**How to drive the CLIs**

1. **Structured mode where it exists, PTY fallback (chosen; from PROMPT.md).** Use each CLI's JSON streaming mode for chat; use a PTY (terminal mode) when a client has no reliable chat mode, and say so in `supports()`. Gives real chat UI (tool cards, diffs, permission cards) where possible and still covers every client.
2. **PTY only, parse the screen.** One code path, but parsing TUI output is fragile and breaks on every CLI release. Rejected.
3. **Official agent SDKs through a Node sidecar.** Structured and documented, but adds a second runtime to ship, and the SDKs are aimed at API-key use, which conflicts with rule 1. Rejected.

**How to show permission requests (Claude Code)** — decided by spike 3:

- A. `--permission-prompt-tool` pointing at a local Nexum MCP server (the Nexum binary run in a stdio MCP mode, talking to the app over a local socket / Windows named pipe).
- B. `PreToolUse` hooks that call the same bridge.
  The spike tries both and records which one is reliable; the adapter uses the winner.

**Usage limits data** — decided by spike 2: stream-json `rate_limits` if present; otherwise a per-account statusline script that writes the JSON it receives to a file Nexum watches. Neither touches credentials.

## 6. Decisions

| Topic                                    | Choice                                                                                                                                                                                                                                                                                                                                                                                            | Source                                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository                               | Public `github.com/lgiucleab/Nexum`                                                                                                                                                                                                                                                                                                                                                               | Decided                                                                                                                                                   |
| JS package manager                       | bun                                                                                                                                                                                                                                                                                                                                                                                               | Decided                                                                                                                                                   |
| SQLite                                   | rusqlite with the `bundled-sqlcipher-vendored-openssl` feature (SQLCipher built from source, same on all three OSes)                                                                                                                                                                                                                                                                              | Decided (feature flag: Engineer's call)                                                                                                                   |
| Contributions                            | CLA via CLA Assistant, text based on the Apache ICLA (owner to have it reviewed legally)                                                                                                                                                                                                                                                                                                          | Decided                                                                                                                                                   |
| Phase 0 code                             | Lives in the real scaffold, phase 1 builds on it                                                                                                                                                                                                                                                                                                                                                  | Decided                                                                                                                                                   |
| Phase 0 UI                               | One plain debug screen, no mockup                                                                                                                                                                                                                                                                                                                                                                 | Decided                                                                                                                                                   |
| Ollama                                   | Not now                                                                                                                                                                                                                                                                                                                                                                                           | Decided                                                                                                                                                   |
| Frontend                                 | React + TypeScript + Vite, Tailwind, shadcn/ui, Zustand, Monaco, xterm.js, react-i18next                                                                                                                                                                                                                                                                                                          | PROMPT.md                                                                                                                                                 |
| Backend                                  | Tauri 2, Rust: tokio, serde, portable-pty, git2, notify, rusqlite                                                                                                                                                                                                                                                                                                                                 | PROMPT.md                                                                                                                                                 |
| Worktree creation                        | May shell out to the `git` CLI where git2's worktree support falls short; git2 for reads                                                                                                                                                                                                                                                                                                          | Engineer's call, confirmed with owner before phase 1                                                                                                      |
| Local IPC for the MCP bridge             | Unix socket on macOS/Linux, named pipe on Windows (via the `interprocess` crate or equivalent)                                                                                                                                                                                                                                                                                                    | Engineer's call, validated in spike 3                                                                                                                     |
| Existing `~/.claude` login               | Can be added as the "default" account: Claude runs with no `CLAUDE_CONFIG_DIR`, so the existing login is used as is. Every other account gets a new folder created by Nexum and is signed in once. Spike 4 checks they do not interfere                                                                                                                                                           | Decided                                                                                                                                                   |
| Worktree when another session is active  | The "use worktree" option is pre-selected; the user can turn it off, with a warning that both sessions will edit the same files                                                                                                                                                                                                                                                                   | Decided                                                                                                                                                   |
| Worktree base, non-git projects, cleanup | Branch from HEAD (uncommitted changes are not carried over, and Nexum says so); non-git project: offer `git init`, else share the folder with a warning; worktree and branch are kept after the session ends until the user deletes them                                                                                                                                                          | Decided                                                                                                                                                   |
| History across restarts                  | Nexum stores each conversation's normalized events in its own SQLite (adds a `messages` table). Reopening shows the history; sending any message resumes the CLI conversation automatically with `--resume <cli_session_id>`                                                                                                                                                                      | Decided                                                                                                                                                   |
| Sign-in status                           | Only from running the official CLI (its auth/status command, or what it emits at session start). Nexum never checks whether a credential file or keychain entry exists                                                                                                                                                                                                                            | Decided                                                                                                                                                   |
| Terminal mode on a chatting session      | Same conversation: stop the stream-json process, open `claude --resume <id>` in the PTY, and allow switching back                                                                                                                                                                                                                                                                                 | Decided                                                                                                                                                   |
| Windows                                  | Native CLI installs only; WSL is out of scope for now                                                                                                                                                                                                                                                                                                                                             | Decided                                                                                                                                                   |
| "Always allow"                           | Stored by Nexum per project in SQLite; never written into the account's CLI settings. New sessions start in the CLI's default permission mode, changeable per session                                                                                                                                                                                                                             | Decided                                                                                                                                                   |
| Local data at rest                       | Nexum's SQLite is encrypted with SQLCipher (AES-256, which keeps ~128-bit strength against quantum attacks). The key is Nexum's own, generated once and kept in the OS secret store (macOS Keychain, Windows Credential Manager, Linux Secret Service). It is never a CLI credential. The CLIs' own transcripts and the project files are outside Nexum's control; OS disk encryption covers them | Decided                                                                                                                                                   |
| Network traffic (relay, sync)            | End-to-end encrypted with a hybrid post-quantum key exchange (ML-KEM-768 + X25519) and AEAD content encryption. Servers only ever see ciphertext                                                                                                                                                                                                                                                  | Decided (requirement for any future networked feature)                                                                                                    |
| Cross-device sync                        | Access chats from macOS, Windows and Linux. Sync carries Nexum's own data (history, projects, account names/colors); never credentials, never CLI config folders. Continuing a synced chat on another device starts a new CLI session with a context summary, because `--resume` needs the CLI's local transcript                                                                                 | Decided: built later (paid phase); phase 1 only lays the groundwork. Transport (Nexum relay, user's own cloud folder, or both) decided when sync is built |
| Sync-ready storage                       | IDs are UUIDv7 and `messages` is append-only, so sync can be added later without migrating keys                                                                                                                                                                                                                                                                                                   | Decided (groundwork in phase 1)                                                                                                                           |
| Spike 4 for Codex and OpenCode           | The owner has no accounts: these two are checked by flags, help output and docs only, and SPIKES.md says so. Gemini is tested with a real account                                                                                                                                                                                                                                                 | Decided                                                                                                                                                   |

## 7. Architecture

```
React UI  ──Tauri commands / events──▶  Rust core
                                          ├─ accounts/   (config_dir per account, status; never reads credential files)
                                          ├─ projects/
                                          ├─ sessions/   (lifecycle, worktree choice)
                                          ├─ adapters/   AgentAdapter trait: claude, codex, gemini, opencode, pty
                                          ├─ permissions/ (bridge for permission requests from the CLI)
                                          ├─ git/        (worktrees on nexum/<session> branches)
                                          ├─ usage/      (normalized usage events → usage_snapshots)
                                          ├─ storage/    (SQLite, migrations)
                                          └─ events.rs   (normalized event types sent to the UI)
```

### AgentAdapter trait

Every client implements the same trait:

- `spawn(account, project_dir, options)`: launches the CLI with the account's isolation variable (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, or whatever spike 4 finds for Gemini and OpenCode).
- `send_message(text, attachments)`
- `events()`: stream of normalized events: partial text, tool call, tool result, diff, permission request, usage, end of turn, error.
- `answer_permission(id, decision)`: allow, deny, always allow.
- `usage()`: latest known limits.
- `interrupt()`, `shutdown()`
- `supports()`: chat, permissions, usage, resume, and whether it runs in terminal mode.

### Data model (SQLite)

- `accounts`: id, client, name, color, icon, config_dir, status, created_at
- `projects`: id, name, path
- `sessions`: id, project_id, account_id, client, mode (chat, terminal), worktree_path, branch, cli_session_id, status, created_at
- `messages`: id, session_id, seq, role, kind, payload_json, created_at (normalized events, so history survives restarts)
- `permission_rules`: id, project_id, client, tool, pattern, created_at ("always allow", kept by Nexum)
- `usage_snapshots`: account_id, ts, five_hour_pct, five_hour_resets_at, seven_day_pct, seven_day_resets_at, cost_usd
- `queue_items`: id, account_id, project_id, prompt, run_after, status

### Repository layout

- `src-tauri/src/`: accounts/, projects/, sessions/, adapters/ (mod.rs, claude.rs, codex.rs, gemini.rs, opencode.rs, pty.rs), permissions/, git/, usage/, storage/, events.rs
- `src/`: features/ (accounts, sessions, chat, ide, usage, review, queue), components/, stores/, i18n/en.json, i18n/es.json
- `docs/DESIGN.md`, `docs/SPIKES.md`, `docs/adr/`
- `CLAUDE.md`, `LICENSE` (AGPL-3.0), `README.md`, `README.es.md`, `CONTRIBUTING.md` (with CLA), `.github/` (issue and PR templates, workflows)

## 8. Phase 0: validation prototypes

Each spike records what works, what does not and the fallback in `docs/SPIKES.md`, with recorded CLI output saved as test fixtures.

1. Claude Code `-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`: several turns in one process; resume with `--resume`.
2. Whether `rate_limits` (five_hour, seven_day) arrives in that mode; else the per-account statusline route.
3. Permission cards: `--permission-prompt-tool` + local Nexum MCP server, compared with `PreToolUse` hooks.
4. Two Claude accounts at once with different `CLAUDE_CONFIG_DIR`; the isolation variable/folder and JSON mode for Codex CLI, Gemini CLI and OpenCode.
5. portable-pty + xterm.js on macOS, Windows and Linux (macOS by hand; Windows by CI plus the owner's PC; Linux by CI with a headless PTY test).

Setup done in phase 0 before the spikes: public repo, LICENSE, READMEs, CONTRIBUTING + CLA, templates, CLAUDE.md, CI on all three OSes (clippy, rustfmt, ESLint, Prettier, cargo test, Vitest, Tauri build), release workflow skeleton.

Phase 0 ends with a stop: summary of SPIKES.md and proposed design changes, then wait for the owner's OK.

## 9. Phase 1: core (after the owner's OK)

- Claude Code account management: add, sign in through the built-in terminal, color, icon, status.
- Projects and sessions in the sidebar; a new session picks project, account, model and whether it uses a worktree.
- Chat with streaming, collapsible tools, diffs inside messages and permission cards.
- Terminal mode for any session.
- Automatic worktrees when a project already has another active session.

Every screen gets a mockup and the owner's OK before it is built; every visible feature gets a dev-mode run and screenshot.

## 10. Working rules

- Conventional Commits, small commits; tests per adapter against recorded CLI output (cargo test, Vitest).
- Header comment in every file; doc comments on every function, struct, component and hook; inline comments on non-obvious logic. All in English.
- Minimal Linear-inspired design, dark theme by default with an optional light theme; the account's color is each session's accent.
- Never commit secrets. Signing certificates and keys go in GitHub Secrets, provided by the owner.
- Ask the owner on any design, architecture, library or interface choice with several reasonable options.

## 11. Open items (for the owner, later)

- Euro conversion for the "API cost equivalent": fixed rate or a network source (phase 4).
- Provider terms: whether each provider's consumer terms allow a third-party app to drive its subscription CLI. To be checked by the owner.
- Gemini CLI uses `@github/keytar` for its own credential storage; bun blocked its install script on the dev machine. Nexum does not depend on it; noted only in case Gemini sign-in behaves differently.
