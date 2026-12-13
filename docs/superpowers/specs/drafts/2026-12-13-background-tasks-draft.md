# Background tasks (right panel): draft

Date: 2026-12-13. Status: **draft, not approved**. Nothing here is decided until the owner says so.
Mockup: `docs/superpowers/mockups/background-tasks.html`. Brief for the session that builds it: `docs/superpowers/prompts/background-tasks.md`.

## Intent

Nexum does more and more work that no visible chat shows: prompts queued for a reset, team agents in panes that aren't on screen, the background `/usage` probe, saved commands and shells left running, one-shot runs ("Write with <CLI>", "Continue here", "Hand off"). The Background tasks item of the right panel's menu lists that work in one place, with its state and the one or two actions that matter, so nothing runs (or waits for the user) unseen.

## What exists to build on

- Queue: `src-tauri/src/queue/mod.rs` (`QueueItem`, `list`, `remove`), `src/features/queue/` (`QueuedCard.tsx`, `useQueueRunner.ts`, `due.ts`), store `queue` and `queueRetry` in `src/stores/app.ts`.
- Sessions: `SessionStatus` (`Idle`, `Running`, `Stopped`, `Error`) in `src-tauri/src/sessions/mod.rs`; `SessionService::waiting` (an open permission question); `focusedContent` and layouts in the store tell which sessions are on screen.
- Teams: `src-tauri/src/teams/`, `src/features/teams/` (`HandOverCard.tsx`), `team://changed` event, store `teams`.
- Limits probe: `src-tauri/src/usage/probe.rs` (`start`, `Skip`, `Outcome`), design `docs/superpowers/specs/2026-12-13-background-limits-design.md`; the frontend is told when a reading lands.
- Terminals: `src/features/terminals/registry.ts` and store `running` (shells, saved commands, CLI views by key).
- One-shots: `one_shot` in `src-tauri/src/adapters/mod.rs`; store `continuing` (a summary being made).
- Process trees: `src-tauri/src/process.rs` (`spawn_tree`), so "Stop" can stop a task and everything it started.
- Notifications: `src/features/notifications/` already tells the user when a queued item sends or a reply lands.

## What counts as a background task

Proposed: anything Nexum started that runs or waits **and is not on screen**.

| Kind                    | Source                            | Counts when                                                 |
| ----------------------- | --------------------------------- | ----------------------------------------------------------- |
| Queued prompt           | `queue`                           | always, until sent or cancelled                             |
| Chat running off screen | sessions + layouts                | `Running` or waiting for permission, and in no visible pane |
| Team agent              | `teams`                           | an agent off screen running, or a hand-over waiting         |
| Limits probe            | `usage/probe.rs`                  | while a probe runs; last result per account kept            |
| Command or shell        | `running`                         | running and in no visible pane                              |
| One-shot run            | `continuing`, commit-message runs | while running                                               |

## States

`Queued` (waits for a time), `Running` (clay dot), `Needs you` (clay text: a permission question or a hand-over), `Done` (green, kept for a short time), `Failed` (red, with the error), `Stopped`. Clay is only used for running and needs you, as in the visual refresh rules.

## Actions

- **Open**: shows the task in the focused pane (chats, team agents, terminals).
- **Stop**: interrupts a chat turn, kills a command's process tree, cancels a one-shot.
- **Send now / Cancel**: queued prompts (reuse the queue's existing actions).
- **Retry**: a failed queued send (reuses `queueRetry`).
- **Dismiss**: removes a done or failed row.
- The probe row has no actions in v1: it only shows "Reading Claude limits · account" and its last outcome (read, skipped: folder not trusted, signed out).

## Approaches

### 1. Derive the list in the frontend

A selector over what the store already has (`queue`, `sessions`, layouts, `teams`, `running`, `continuing`), plus one new backend event for the probe's start and end.

- For: almost no backend work; every row already has its actions somewhere in the store.
- Against: anything the frontend can't see (the probe, commit-message runs, git pull/push in flight) needs ad-hoc events one by one; no single "stop" path.

### 2. A backend task registry

A `tasks` module every background job registers with (id, kind, label, project, state, started, cancel handle), emitting `tasks://changed`. The panel just renders it.

- For: one uniform model, one stop path, ready for future kinds.
- Against: touches every subsystem (queue, sessions, teams, terminals, probe, git) and duplicates state the store already holds, so two sources of truth for sessions and the queue.

### 3. Hybrid (recommended)

Approach 1 for everything the store already knows (queue, sessions, teams, terminals), and a small backend registry only for jobs that are invisible to the frontend today: the probe and one-shot runs (later git network operations). The panel merges both into one list.

- For: no duplicated state for sessions and the queue; the invisible jobs get a proper home; small.
- Against: two sources merged in one selector; the registry is a new module (small, `Vec` behind a mutex plus an event).

**Recommendation:** approach 3.

## Badge

The menu item shows a count of running plus needs-you tasks, and the clay dot when any needs you. No badge for queued or done.

## Open questions for the owner

1. **What counts?** Proposed default: the table above; on-screen work is not listed (it's already visible).
2. **The limits probe:** list it, or keep it silent? Proposed default: one quiet row while it runs and the last outcome per account, no badge count.
3. **Done rows:** how long do they stay? Proposed default: until dismissed or 1 hour, not across restarts.
4. **Other devices' queued prompts:** Proposed default: listed with "from <device>" and no Send now (the queue already has rules for that).
5. **Stop on a team agent:** stops only that agent's turn, or the team? Proposed default: only that agent.
6. **Claude Code's own background shells** (`run_in_background` tool calls inside a chat): Proposed default: not in v1; they belong to the chat that started them.
7. **Notifications:** Proposed default: no new ones; the existing queue and reply notifications stay as they are.
8. **Scope:** all projects or the active one? Proposed default: all projects, grouped by project, the active one first.

## Non-goals

- Starting new kinds of background work (scheduled prompts, automatic retries on limits, account rotation: rule 3).
- A log viewer for commands (Open shows the terminal).
- Syncing the list across devices beyond what the queue already syncs.

## Test ideas

- Selector unit tests: an on-screen running chat is not listed; an off-screen one is; a pending permission makes "Needs you"; queue items sort by `run_after`; other devices' items have no Send now.
- Registry (Rust): register, update, finish, cancel; the probe registers and finishes on every `Outcome` and `Skip`; events emitted in order.
- Stop: a command's whole process tree ends (`spawn_tree`), a chat turn is interrupted through `AgentSession::interrupt`.
- Component: badge counts only running and needs you; clay only on those states; every string from `en.json` and `es.json`.
