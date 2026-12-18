# Nexum: instructions for Claude

Nexum is an FSL-1.1-ALv2 (Functional Source License) Tauri 2 desktop app that launches the official AI coding CLIs (Claude Code, Codex CLI, Gemini CLI, OpenCode) as child processes and shows them as a chat or a terminal, with several accounts at once. Full design: `docs/DESIGN.md`. Spike results: `docs/SPIKES.md`. Current plan: `docs/superpowers/plans/`.

## Rules that are never broken

1. No AI provider APIs and no AI provider API keys. Only the official CLIs the user has installed. (Tokens for work-tracking integrations such as Linear or Jira are allowed; they live in the OS keychain.) Exception: each provider's own usage endpoint, called as rule 2 allows, to show usage and limits.
2. Never read, copy, move or send credentials or tokens. Sign-in is always done by the official CLI, in the built-in terminal. Two exceptions: (a) Usage and limits: Nexum may read a CLI's own sign-in token in memory and send it only to that provider's own usage endpoint. The token is never stored, logged, copied or sent anywhere else. (b) The built-in browser (Chromium) may import cookies from the user's Chrome and keep saved passwords. All browser data is encrypted on disk and, when synced, end-to-end encrypted with post-quantum keys (hybrid ML-KEM-768); it never leaves the device unencrypted. Outside those exceptions, no code may open, stat or parse a CLI credential file or keychain entry (`src-tauri/tests/guard_credentials.rs` enforces this).
3. Switching accounts can be automatic when a limit is reached. It only changes which account's own config folder the official CLI runs with; it never reads or copies credentials (rule 2).
4. macOS, Windows and Linux from the first commit: paths through `std::path`, nothing that assumes bash, CI that builds on all three.
5. English and Spanish interface from the first component: no hard-coded strings, everything in `src/i18n/en.json` and `src/i18n/es.json` (ESLint enforces it).
6. Everything in the repository is in English: code, comments, commits, README, docs, templates. Only `src/i18n/es.json`, `README.es.md` and `docs/PRIVACY.es.md` are in Spanish.

## Stack

- Backend: Tauri 2, Rust (tokio, serde, portable-pty, notify, rusqlite with SQLCipher from phase 1); git through the user's `git` CLI (no git2).
- Frontend: React + TypeScript + Vite, Tailwind, shadcn/ui, Zustand, Monaco, xterm.js, react-i18next.
- Package manager: **bun**. Tests: `cargo test`, Vitest.

## Layout

- `src-tauri/src/`: `adapters/` (AgentAdapter trait + one file per CLI, `pty.rs`), `permissions/`, `events.rs`, later `accounts/`, `projects/`, `sessions/`, `git/`, `usage/`, `storage/`.
- `src-tauri/tests/`: integration tests; `spike_*.rs` are `#[ignore]` live tests; `fixtures/` holds redacted CLI recordings.
- `src/`: `features/`, `components/`, `stores/`, `i18n/`.

## Commands

```bash
bun install
bun run tauri dev            # run the app
bun run lint                 # ESLint + Prettier check
bun run test                 # Vitest
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo test -- --ignored spike_   # live spikes: use real CLIs and real accounts (costs usage)
```

## Code comments

- A header comment in every file explaining its purpose.
- Doc comments on every function, struct, component and hook (`///` in Rust, TSDoc in TypeScript).
- Inline comments on non-obvious logic. Explain why, not only what. English only.

## Commits and workflow

- Conventional Commits, small commits.
- Adapters get tests against recorded CLI output. Recordings are redacted (no emails, home paths, account ids).
- Ask the owner before design, architecture, library or interface decisions with several reasonable options (UI component libraries are the exception: Claude may choose them). Show a mockup before building each screen.
- Never commit secrets. Signing keys live in GitHub Secrets.
