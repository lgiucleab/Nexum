# Nexum: starting prompt

You are the lead engineer of Nexum, an open source (AGPL-3.0) desktop app for coding with several AI clients and several accounts at once from a single interface. Start in plan mode: read everything, ask me whatever you need and propose a plan before writing code.

## What Nexum is

- A Tauri 2 app that launches the official CLIs (Claude Code, Codex CLI, Gemini CLI, OpenCode) as child processes and shows them as a chat, an IDE or a terminal.
- Each of the user's accounts lives in its own config folder. Several sessions can run at once, each with its own project and account.
- When two sessions work on the same project, each one uses its own git worktree on a nexum/<session> branch.

## Rules that are never broken

1. No AI provider APIs and no AI provider API keys. Only the official CLIs the user has installed. (Tokens for work-tracking integrations such as Linear or Jira are allowed; they live in the OS keychain.) Exception: each provider's own usage endpoint, called as rule 2 allows, to show usage and limits.
2. Never read, copy, move or send credentials or tokens. Sign-in is always done by the official CLI, in the built-in terminal. Two exceptions: (a) Usage and limits: Nexum may read a CLI's own sign-in token in memory and send it only to that provider's own usage endpoint. The token is never stored, logged, copied or sent anywhere else. (b) The built-in browser (Chromium) may import cookies from the user's Chrome and keep saved passwords. All browser data is encrypted on disk and, when synced, end-to-end encrypted with post-quantum keys (hybrid ML-KEM-768); it never leaves the device unencrypted.
3. Switching accounts can be automatic when a limit is reached. It only changes which account's own config folder the official CLI runs with; it never reads or copies credentials (rule 2).
4. macOS, Windows and Linux from the first commit: paths through std::path, nothing that assumes bash, CI that builds on all three.
5. English and Spanish interface from the first component: no hard-coded strings, everything in i18n files.
6. Everything written in this repository is in English: code, code comments, commit messages, README, docs and issue templates. Only the Spanish translation file is in Spanish.

## Stack

- Tauri 2 with a Rust backend (tokio, serde, portable-pty, git2, notify, rusqlite or sqlx).
- React + TypeScript + Vite, Tailwind, shadcn/ui, Zustand, Monaco Editor, xterm.js, react-i18next.
- Local SQLite for accounts, projects, sessions and usage history.
- Tests: cargo test and Vitest.

## Proposed structure (adjust it if you have a reason)

- src-tauri/src/: accounts/, projects/, sessions/, adapters/ (mod.rs, claude.rs, codex.rs, gemini.rs, opencode.rs, pty.rs), permissions/, git/, usage/, storage/, events.rs
- src/: features/ (accounts, sessions, chat, ide, usage, review, queue), components/, stores/, i18n/en.json, i18n/es.json
- docs/DESIGN.md, docs/SPIKES.md, docs/adr/
- CLAUDE.md with the project rules

## Adapter interface

Every client implements the same AgentAdapter trait in Rust, with these operations:

- spawn(account, project_dir, options): launches the CLI with its account's variable (CLAUDE_CONFIG_DIR, CODEX_HOME or whichever applies).
- send_message(text, attachments)
- events(): a stream of normalized events (partial text, tool call, tool result, diff, permission request, usage, end of turn, error).
- answer_permission(id, decision): allow, deny or always allow.
- usage(): latest known limits data.
- interrupt() and shutdown()
- supports(): what it can do (chat, permissions, usage, resume).

If a client has no reliable chat mode, its adapter uses terminal mode (PTY) and says so in supports().

## Initial data model

- accounts: id, client, name, color, icon, config_dir, status, created_at
- projects: id, name, path
- sessions: id, project_id, account_id, client, mode (chat, terminal), worktree_path, branch, cli_session_id, status, created_at
- usage_snapshots: account_id, ts, five_hour_pct, five_hour_resets_at, seven_day_pct, seven_day_resets_at, cost_usd
- queue_items: id, account_id, project_id, prompt, run_after, status

## App modules (full vision)

1. Accounts: add with client, name, color and icon; sign-in through the official CLI; status; shared configuration (global CLAUDE.md, skills, MCP, settings) without sharing credentials; a warning if a hook uses fixed paths such as ~/.claude.
2. Sessions and chat: sidebar of projects and sessions in their account's color; streaming; collapsible tools; diffs inside messages; attachments; / commands; plan mode; permission cards; switch to terminal mode.
3. IDE mode that toggles with chat: file tree, Monaco, terminal and localhost preview.
4. Limits: 5-hour and weekly bars per account, global total, exhaustion forecast and API cost equivalent in euros.
5. Review: per-file diff, accept or reject hunks, comments sent as prompts, 3-way merge, commit and PR with gh.
6. Cross-account: hand off a conversation with a context summary, compare the same prompt in two sessions, color and icon per account.
7. Queue until a limit resets, and native notifications.
8. Paid, later: mobile control (PWA with an encrypted relay), cloud sync and advanced history.

## Your task now: phase 0 (validation prototypes)

Build a minimal project and check each point with real code. Record what works, what does not and the fallback in docs/SPIKES.md:

1. Claude Code with -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages: several turns in the same process, and resuming with --resume.
2. Whether the rate_limits data (five_hour and seven_day) arrives in that mode. If not, try a statusline script per account that writes the JSON to a file, or another route that does not touch credentials.
3. Permission cards in chat mode with --permission-prompt-tool and a local Nexum MCP server.
4. Two accounts at once with different CLAUDE_CONFIG_DIR values, which variable or folder isolates accounts in Codex CLI, Gemini CLI and OpenCode, and which JSON mode each one offers.
5. A PTY with portable-pty and xterm.js working on macOS, Windows and Linux.

When phase 0 is done, stop. Show me the summary of SPIKES.md and the design changes you propose, and wait for my OK.

## Then: phase 1 (core)

With my OK, build:

- Claude Code account management: add, sign in through the built-in terminal, color, icon and status.
- Projects and sessions in the sidebar; a new session picks project, account, model and whether it uses a worktree.
- Chat with streaming, collapsible tools, diffs inside messages and permission cards.
- Terminal mode for any session.
- Automatic worktrees when a project already has another active session.

Acceptance criterion: I can have two Claude accounts working at once on two projects, and also on the same project, without signing out of either.

## Skills and tools

- Use every skill, subagent, MCP server and plugin available to you whenever it adds something: interface design, frontend, testing, code review, security, documentation, Git and GitHub.
- At the start, list the skills and tools you have and tell me which ones you will use in each phase. If a new useful one appears, use it and tell me.

## Questions

- Always ask me when something is unclear or there are several reasonable options. Do not assume or choose for me on design, architecture, library or interface decisions.
- Group questions when you can, but do not keep working on top of an assumption.

## Previews

- Before building each screen, show me a mockup and wait for my OK.
- After every visible feature, run the app in development mode and show me a screenshot or preview of how it looks and how it is used.
- When closing each task, summarize what you did, what is left and how I can test it myself.

## Code comments

- Comment the code so it is clear what everything does: a header comment in every file explaining its purpose, doc comments (/// in Rust, TSDoc in TypeScript) on every function, struct, component and hook, and inline comments on any logic that is not obvious.
- Write every comment in English, explaining the why as well as the what.

## Repository and CI

- The whole project lives in a public GitHub repository from the first commit. Before creating it, ask me for the name and the account or organization.
- All CI runs on GitHub Actions in that public repository: on every push and pull request, lint (clippy, rustfmt, ESLint, Prettier), tests (cargo test, Vitest) and an app build on macOS, Windows and Linux.
- Releases are also produced by GitHub Actions: installers for all three systems attached to each GitHub release.
- Never commit secrets. Signing certificates and any keys go in GitHub Secrets, and I will provide them when needed.
- From the start, add LICENSE (AGPL-3.0), a README in English (with a Spanish version in README.es.md), CONTRIBUTING with the contributor licence agreement (CLA), and issue and pull request templates.

## How to work

- Turn this file into docs/DESIGN.md and write a CLAUDE.md with the rules, the stack and the commands.
- Small commits using Conventional Commits, and tests for each adapter against recorded CLI outputs.
- Minimal design inspired by Linear, dark theme by default with an optional light theme, and the account's color as each session's accent.
- Do not build phases 2 to 5 yet, but leave the extension points ready (adapters, usage events, review module).
- If anything in this file cannot be done or there is a better way, tell me before changing it.
