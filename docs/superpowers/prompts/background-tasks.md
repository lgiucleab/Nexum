# Brief: Background tasks in the right panel

Paste this into a new Claude Code session at the root of the Nexum repository.

---

You are starting the **Background tasks** feature of Nexum's right panel (no shortcut (menu only)). It is one item of the panel's menu (Changes, Browser, Files, Terminal, Side chat, Background tasks), next to the chat.

Read first:

1. `CLAUDE.md` (binding rules: no provider APIs or keys, never read credentials, macOS/Windows/Linux, every UI string in `src/i18n/en.json` and `es.json`, repository in English, header and doc comments, Conventional Commits).
2. The draft: `docs/superpowers/specs/drafts/2026-12-13-background-tasks-draft.md`. It lists what exists to build on, the approaches with a recommendation, open questions with proposed defaults, non-goals and test ideas. It is a draft, not an approved design.
3. The mockup: `docs/superpowers/mockups/background-tasks.html` (static, Blend dark palette).
4. `docs/DESIGN.md` and `docs/superpowers/specs/2026-12-12-visual-refresh-design.md` (tokens, clay only for focus, running and needs you; sans-serif only).
5. `src/features/changes/RightPanel.tsx` and `src/stores/app.ts` (`rightTab`, `rightTargets`), and whatever the right panel's menu looks like by now: Changes, Files and Terminal were being built when this brief was written, so check the current code before assuming its shape.

How to work:

- Follow the superpowers flow: **brainstorming → spec → plan → implementation**. Use the brainstorming skill first, then write the approved spec to `docs/superpowers/specs/<date>-background-tasks-design.md` and the plan under `docs/superpowers/plans/`.
- **Ask the owner before any design, architecture, library or interface decision** with several reasonable options, one question at a time. The draft's proposed defaults are suggestions to put to the owner, not decisions.
- Show the owner the mockup (update it if the answers change it) and get an OK before building the screen.

Owner decisions still needed before the spec, at least the draft's open questions 1, 2, 3 and 5 (what counts, whether the limits probe is listed, how long done rows stay, what Stop does on a team agent); the remaining questions in the draft can be settled during brainstorming.

Notes: Derive what the store already knows (queue, sessions, teams, terminals) and add a small backend registry only for the work the frontend can't see today (the `/usage` probe in `src-tauri/src/usage/probe.rs`, one-shot runs), if the owner picks the hybrid approach. Clay only for running and needs you.

When it is built: tests (cargo test, Vitest), `bun run lint`, `cargo clippy --all-targets -- -D warnings`, a dev-mode run and a screenshot, and a short entry in `docs/DESIGN.md` like the other built features.
