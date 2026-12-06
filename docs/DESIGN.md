# Nexum design

Status: approved (2026-12-06); updated after phase 0 with the owner-approved design changes from `docs/SPIKES.md` and the phase 1 interface (mockup approved 2026-12-06). Source: `PROMPT.md`, plus the decisions taken in the planning conversation (marked **Decided**). Calls made by the lead engineer that the owner has not explicitly approved are marked **Engineer's call**.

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
- The phase 1 window looks like the approved mockup (§9): rail, sidebar, chat, right panel, and a split grid where several sessions (different CLIs, or the same CLI and different accounts) are visible at once.

**Non-goals for now**

- Phases 2–5 (IDE mode, limits dashboard, review, cross-account, queue). Only their extension points are left ready.
- Ollama / local models. **Decided:** not implemented now. Noted for later as a "local backend" attached to an OpenCode/Codex/Claude account.
- Paid features (mobile relay, cloud sync, advanced history).
- Agent roles (named agents in team groups) and agents messaging each other. **Decided:** later; the sidebar leaves room for groups.
- Installing skills, plugins and extensions from each CLI's own marketplace. **Decided:** wanted; its own phase after phase 1, through each CLI's own install commands into the account's config folder.
- Voice input. Later; if built, it uses the OS's own dictation (a cloud speech service would break rule 1).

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

**How to show permission requests (Claude Code)** — decided by spike 3: `--permission-prompt-tool stdio`. The CLI sends `can_use_tool` control requests on stdout and Nexum answers on stdin, on the same pipe. The MCP-server route works too and stays the documented fallback; hooks were not needed.

**Usage limits data** — decided by spike 2: the `rate_limit_event` in stream-json, which arrives with each turn. The statusline route is the fallback for terminal-only sessions and is not built. Neither touches credentials.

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
| Permissions                              | Over the CLI's own pipe (`--permission-prompt-tool stdio`); no MCP bridge, no local IPC                                                                                                                                                                                                                                                                                                           | Decided after phase 0                                                                                                                                     |
| Sign-in and status                       | `claude auth login` in the built-in terminal with the account's variables; status from `claude auth status --json`                                                                                                                                                                                                                                                                                | Decided after phase 0                                                                                                                                     |
| Child environment                        | CLIs get a curated environment (system basics, the login shell's PATH with the CLI's folder first, the account's isolation variables), never everything Nexum inherited                                                                                                                                                                                                                           | Decided after phase 0                                                                                                                                     |
| Process control                          | `process-wrap`: process group on macOS/Linux, job object and no console window on Windows, so shutdown ends the whole process tree                                                                                                                                                                                                                                                                | Engineer's call after phase 0 review                                                                                                                      |
| Gemini                                   | Limited client: Workspace/Vertex sign-ins only (Google refuses personal logins); Nexum asks before trusting a folder (`--skip-trust` only after the user agrees)                                                                                                                                                                                                                                  | Decided                                                                                                                                                   |
| CLI stderr                               | Shown as warnings, not errors                                                                                                                                                                                                                                                                                                                                                                     | Decided after phase 0                                                                                                                                     |
| Cost per turn                            | Shown after each turn (a customized account can cost about $0.30 for its first turn)                                                                                                                                                                                                                                                                                                              | Decided after phase 0                                                                                                                                     |
| Look                                     | Follows the owner's reference screenshots (kept out of the repo) as built in the approved mockup: near-black panels, thin borders, one amber accent, small Inter text, JetBrains Mono for code, tools and branches                                                                                                                                                                                | Decided                                                                                                                                                   |
| Accent and account color                 | Amber is the app's only accent (active toggles, primary buttons, "needs you" states). The account's color marks its ring in the rail, its dot on sessions and its CLI badge                                                                                                                                                                                                                       | Decided (mockup)                                                                                                                                          |
| Chat and CLI views                       | Two views of one session. The CLI view runs the CLI's own interactive screen in the built-in terminal, resuming the same conversation (`claude --resume <id>`); switching stops one process and starts the other                                                                                                                                                                                  | Decided                                                                                                                                                   |
| Split grid                               | Any session, terminal or command can go in any pane, including the same CLI twice or two accounts of one CLI. Layouts 1, 2 and 2×2, saved per project. Each pane's footer has its own Chat/CLI switch, branch and account usage                                                                                                                                                                   | Decided                                                                                                                                                   |
| Git panel                                | Right panel "Changes" tab: status, commit, pull, push through the `git` CLI; "Write with <CLI>" asks the session's own CLI for a commit message                                                                                                                                                                                                                                                   | Decided (mockup)                                                                                                                                          |
| CLI icons                                | Official logos, small, only to identify each CLI; Nexum draws its own icons for everything else                                                                                                                                                                                                                                                                                                   | Engineer's call                                                                                                                                           |

## 7. Architecture

```
React UI  ──Tauri commands / events──▶  Rust core
                                          ├─ accounts/   (config_dir per account, status; never reads credential files)
                                          ├─ projects/
                                          ├─ sessions/   (lifecycle, worktree choice)
                                          ├─ adapters/   AgentAdapter + AgentSession: claude, codex, gemini, opencode, pty, discovery
                                          ├─ layouts/    (split-grid layouts per project)
                                          ├─ git/        (worktrees on nexum/<session> branches)
                                          ├─ usage/      (normalized usage events → usage_snapshots)
                                          ├─ storage/    (SQLite, migrations)
                                          └─ events.rs   (normalized event types sent to the UI)
```

### AgentAdapter trait

Split in two after phase 0 (all operations kept):

- `AgentAdapter`: `supports()` (chat, permissions, usage, resume, terminal mode) and `spawn(account, project_dir, options)`, which launches the CLI with the account's isolation variables and returns an `AgentSession` plus its event stream.
- `AgentSession`: `send_message(text, attachments)`, `answer_permission(id, decision)` (allow, deny, always allow), `usage()`, `interrupt()`, `shutdown()`.
- Events: partial text, tool call, tool result, diff, permission request, usage, end of turn (with cost), CLI exit, warning/error.
- Isolation is a set of variables per client: Claude `CLAUDE_CONFIG_DIR`; Codex `CODEX_HOME`; Gemini `GEMINI_CLI_HOME`; OpenCode `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME`.
- Two session styles behind the same trait: Claude keeps one process per session; Codex (`exec --json`, or `app-server` for permissions) and OpenCode (`run --format json`) start one process per message and continue with a session id.

### Data model (SQLite)

- `accounts`: id, client, name, color, icon, config_dir, status, created_at
- `projects`: id, name, path
- `sessions`: id, project_id, account_id, client, mode (chat, terminal), worktree_path, branch, cli_session_id, status, created_at
- `messages`: id, session_id, seq, role, kind, payload_json, created_at (normalized events, so history survives restarts)
- `permission_rules`: id, project_id, client, tool, pattern, created_at ("always allow", kept by Nexum)
- `usage_snapshots`: account_id, ts, status (e.g. `allowed_warning`), five_hour_pct, five_hour_resets_at, seven_day_pct, seven_day_resets_at, cost_usd
- `layouts`: id, project_id, kind (single, two, grid), panes_json (which session, terminal or command is in each pane, and its view)
- `queue_items`: id, account_id, project_id, prompt, run_after, status

### Repository layout

- `src-tauri/src/`: accounts/, projects/, sessions/, adapters/ (mod.rs, claude.rs, codex.rs, gemini.rs, opencode.rs, pty.rs, discovery.rs), layouts/, git/, usage/, storage/, events.rs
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

The window follows the approved mockup (`.superpowers/mockups/phase1.html`, git-ignored):

- **Rail:** Nexum logo, one ring per account (fill = five-hour usage, dot = sign-in status), add account, settings.
- **Sidebar:** search (⌘K), projects with diff counts, sessions (CLI badge, account dot, status line, amber "wants to use …" when a permission is pending, ⌘1–9), "Terminals and commands" with run dots, add project.
- **Chat:** header (account, branch, Chat/CLI switch, split, right panel), streaming replies, collapsible tool rows, diffs inside messages, permission cards (allow, always allow in this project, deny), cost/time/limit after each turn, composer with model, effort, permission mode and context use.
- **Right panel:** Changes tab (branch, commit message, Commit, "Write with <CLI>", changed files, pull, push, worktree note); Agent and Files tabs as placeholders.
- **Split grid:** layouts 1, 2 and 2×2; drag sessions, terminals and commands into panes; per-pane Chat/CLI switch, branch and usage.

Features:

- Claude Code account management: add, sign in through the built-in terminal (`claude auth login`), name, color, status (`claude auth status --json`).
- Projects and sessions; a new session picks project, account, model and whether it uses a worktree.
- Chat and CLI views of the same session.
- History in SQLCipher storage, resumed automatically with `--resume`.
- Automatic worktrees when a project already has another active session.

Built as several plans in order: (1) storage, accounts, projects and sessions in the backend; (2) the window shell and chat; (3) CLI view, terminals and the split grid; (4) worktrees and the git panel.

Status: plans 1a (backend) and 1b (window shell and chat) are built. In 1b the composer also sets the session's effort (`--effort`) and permission mode (Ask before edits, Accept edits, Plan only; the modes that skip prompts are not offered). Changing them stops a running CLI, and the next message resumes the conversation with the new flags. The right panel, diff counts and the CLI half of the Chat/CLI switch arrive with plans 1c and 1d.

Every screen gets a mockup and the owner's OK before it is built; every visible feature gets a dev-mode run and screenshot.

## 10. Working rules

- Conventional Commits, small commits; tests per adapter against recorded CLI output (cargo test, Vitest).
- Header comment in every file; doc comments on every function, struct, component and hook; inline comments on non-obvious logic. All in English.
- Minimal Linear-inspired design following the approved mockup, dark theme by default with an optional light theme; amber is the app accent and the account's color marks its sessions.
- Never commit secrets. Signing certificates and keys go in GitHub Secrets, provided by the owner.
- Ask the owner on any design, architecture, library or interface choice with several reasonable options.

## 11. Open items (for the owner, later)

- Euro conversion for the "API cost equivalent": fixed rate or a network source (phase 4).
- Provider terms: whether each provider's consumer terms allow a third-party app to drive its subscription CLI. To be checked by the owner.
- Gemini CLI uses `@github/keytar` for its own credential storage; bun blocked its install script on the dev machine. Nexum does not depend on it; noted only in case Gemini sign-in behaves differently.
