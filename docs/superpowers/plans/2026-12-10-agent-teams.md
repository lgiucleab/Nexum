# Agent teams Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Planner / Builder / Reviewer teams whose hand-overs are cards the owner approves, with an optional capped automatic mode.

**Architecture:** A `teams` backend module stores teams, agents and pending hand-overs; a watcher on the session event feed turns each team agent's turn end into a hand-over (sent at once in automatic mode). The frontend lists teams in the sidebar, creates them from a dialog, opens them in a new three-pane layout, and shows the pending hand-over as a card under the agent's chat.

**Tech Stack:** Rust (rusqlite, tokio broadcast), Tauri commands/events, React + Zustand, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-10-agent-teams-design.md`

## Global Constraints

- Roles are `planner`, `builder`, `reviewer`; routing planner→builder, builder→reviewer (with diff), reviewer→builder.
- Automatic mode off by default; default limit 3; a round is one builder→reviewer send.
- Briefs (English, sent to the CLI only) exactly as in the spec's table.
- Every UI string in `src/i18n/en.json` and `es.json`; header + doc comments everywhere.
- No credentials touched; teams are not synced.

## Review Focus

1. Automatic mode never sends past the limit, including when two turns end close together.
2. A Builder hand-over with no changes still sends (no empty diff block) and a huge diff is capped.
3. Deleting the team's worktree ends the team and its agents reappear in Sessions.
4. Team creation that fails half-way (second session insert fails) leaves no worktree or sessions behind.
5. A hand-over sent while the receiving agent is running queues as a normal message (the service handles a running process) and never forks a CLI-view session (send refuses InCliView → card stays).

---

### Task 1: Storage, template, turn reply

**Files:** Create `src-tauri/src/teams/mod.rs`; modify `src-tauri/src/storage/migrations.rs`, `src-tauri/src/sessions/messages.rs`, `src-tauri/src/lib.rs` (`pub mod teams`).

**Interfaces (produces):**

- `enum Role { Planner, Builder, Reviewer }` (serde lowercase) with `next(self) -> Role`, `brief(self) -> &'static str`, `default_mode(self) -> &'static str` (`"plan"`, `"acceptEdits"`, `"plan"` — use the permission-mode strings the composer already sends).
- `struct Team { id, project_id, name, auto: bool, max_rounds: u32, reviews: u32, created_at, agents: Vec<TeamAgent{role, session_id}>, handovers: Vec<HandOver> }`; `struct HandOver { id, from: Role, to: Role, text, with_diff: bool, created_at }`.
- `insert(db, &Team)`, `list(db, project_id) -> Vec<Team>`, `of_session(db, session_id) -> Option<(Team, Role)>`, `put_handover(db, team_id, HandOver)` (replaces the sender's), `take_handover(db, id) -> Option<(Team, HandOver)>`, `delete_handover(db, id)`, `count_review(db, team_id)`, `delete(db, team_id)`.
- `messages::turn_reply(db, session_id) -> Result<String>`: every `text_delta` text after the last `user_message`, joined.

- [ ] Tests first (in-module, temp db): round-trip a team with three agents; `put_handover` twice for one sender keeps one; `of_session` finds the role; `turn_reply` returns only the last turn's text. Run `cargo test --lib teams::` → fail; implement; pass.
- [ ] Commit `feat(teams): storage and template`.

### Task 2: "From" messages and the brief

**Files:** `src-tauri/src/events.rs`, `src-tauri/src/sessions/service.rs`, every `UserMessage {` constructor, `src-tauri/tests/session_service.rs`, `src/lib/api.ts` (event type).

**Interfaces:** `UserMessage { text, attachments, from: Option<String> }` (`#[serde(default, skip_serializing_if = "Option::is_none")]`). `SessionService::send_from(id, text, from: Option<Role>, sink)`: stores the message with `from`, and when the session is a team agent with no stored messages yet, sends `brief + "\n\n" + text` to the CLI while storing only `text`.

- [ ] Test: a team agent's first send reaches the fake adapter with the brief first; the stored user message has the plain text and `from`; the second send has no brief. Red, implement, green. Commit `feat(teams): hand-over messages and role briefs`.

### Task 3: Team service, watcher, commands

**Files:** Create `src-tauri/src/teams/service.rs`, `src-tauri/src/teams/commands.rs`; modify `lib.rs` (commands, watcher start), `sessions/service.rs` (`delete_worktree` deletes a team whose worktree it removes), `relay/client.rs` (`remote_sink` → `pub(crate)`).

**Interfaces:**

- `create(svc, db, data_dir, NewTeam{project_id, name, agents: [{role, account_id, client, permission_mode}], auto, max_rounds}) -> Team`: planner session with `use_worktree`, the others on the same `worktree_path`/`branch`; on any failure deletes what it made (sessions and worktree).
- `decide(team, from, turn_error) -> Decision { AutoSend, Card }` (pure; AutoSend only when auto, no error, and — for builder→reviewer — `reviews < max_rounds`; reviewer→builder auto only when `reviews < max_rounds`).
- `on_turn_end(...)`: builds the hand-over (text = `turn_reply`, `with_diff` = from builder), then sends or stores it; emits `team://changed`.
- `send(id, to: Option<Role>, text: Option<String>)`: diff appended at send time when `with_diff` (omitted when empty); counts a review when to = reviewer; delivers with `send_from`; deletes the hand-over only after the send is accepted.
- Commands: `teams_list(projectId)`, `team_create(new)`, `team_send_handover(id, to?, text?)`, `team_dismiss_handover(id)`.

- [ ] Tests: `decide` table (manual, auto under/at limit, error turn); `create` rollback when the second session fails (fake adapter not needed: make the account id unknown); a builder hand-over with no changes sends without a diff block. Red, implement, green. Commit `feat(teams): team service, watcher and commands`.

### Task 4: Frontend state and three-pane layout

**Files:** `src/lib/api.ts`, `src/stores/app.ts`, `src/stores/layout.ts`, `src/features/panes/LayoutSwitch.tsx`, `PaneGrid.tsx`, tests.

**Interfaces:** `LayoutKind` gains `"three"` (`PANE_COUNT.three = 3`, three columns). Store: `teams: Record<projectId, Team[]>`, loaded with the project data and on `team://changed`; `openTeam(team)` sets the project's layout to `three` with planner, builder, reviewer chats, focus 0; `createTeam`, `sendHandOver`, `dismissHandOver`.

- [ ] Tests: `openTeam` layout; a `team://changed` event reloads teams. Commit `feat(teams): team state and three-pane layout`.

### Task 5: Sidebar, New team dialog, hand-over card

**Files:** Create `src/features/teams/{TeamGroup,NewTeamDialog,HandOverCard}.tsx` + tests; modify `ProjectGroup.tsx`/`Sidebar.tsx` (Teams section, agents hidden from Sessions), the chat transcript (card after the last reply; "From <role>" label on user messages), i18n.

- [ ] Tests: dialog defaults (modes, auto off, 3) and submit payload; card Send/Edit/Another agent/Dismiss call the store; team agents not in Sessions; "From Planner" shown. Commit `feat(teams): sidebar, new team dialog and hand-over cards`.

### Task 6: Docs, visual check, review

- [ ] DESIGN.md paragraph; run every check; check in the browser with the fake backend; commit `docs: agent teams`; final review; PR; merge when `gh pr checks` exits 0.
