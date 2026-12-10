# Agent teams: design

Status: approved by the owner 2026-12-10 (mockup `.superpowers/mockups/phase17-teams.html`, not committed).

## Intent

The owner wants several sessions to work on one task as a team, so plans, diffs and review findings stop being copied between chats by hand. The example that defines it: a Planner writes a plan, a Builder carries it out, a Reviewer on a different model checks the diff, and the Reviewer's findings go back to the Builder until the review is clean.

## Goals

- A team of three agents (Planner, Builder, Reviewer) in one project, each an ordinary session with its own CLI, account and mode.
- Hand-overs between agents as cards the owner approves, edits, redirects or dismisses.
- An optional automatic mode with a round limit.
- Teams visible in the sidebar; a team opens its agents side by side.

## Non-goals

- Custom templates or roles (owner: built-in template only).
- Parallel builders or agents choosing whom to message.
- Syncing teams to other devices (sessions still sync; on another device they show as plain sessions).
- Teams on the phone (the phone shows the agents as plain sessions).

## Anti-goals

- Usage spent without the owner seeing it: automatic mode is off by default and always capped.
- Any change to rule 1–3: agents are official CLIs on accounts the owner picked; no APIs, no credentials, no automatic account switching.

## Approaches

- **A. Nexum carries the hand-overs (chosen by the owner).** Routing comes from the template; each hand-over is a card. Works with every CLI and account mix and reuses chat, grid, worktrees and permission cards.
- B. Agents message each other through a local MCP tool. More autonomy, but needs the local bridge rejected after phase 0 and spends usage without a card.
- C. The CLIs' own sub-agents. Claude only, one account, invisible in the sidebar.

## Design

**Template (fixed).** Roles in order, each with a brief Nexum puts before the agent's first message to its CLI (not shown in the chat):

| Role     | Default mode | Brief                                                                                                               | Hands over to            |
| -------- | ------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Planner  | Plan only    | Read the code and write a step-by-step plan for the task: files to change and tests to add. Do not edit files.      | Builder                  |
| Builder  | Accept edits | Carry out the plan you are given, with tests, and run them. Say briefly what you changed.                           | Reviewer (with the diff) |
| Reviewer | Plan only    | Review the changes you are given. List concrete problems with file and line, or say it is ready. Do not edit files. | Builder                  |

**Creating a team.** Sidebar → project → Teams ＋ opens New team: task name, account and mode per role (modes default as above; the model is the account's default), and "Hand over automatically, up to N rounds" (off, N = 3). Start team creates one worktree on a `nexum/` branch named from the task (the Planner's session gets it; the other two share it, as Hand off already does), creates the three sessions titled "<task> · <Role>", stores the team, and opens the three agents in a new three-pane layout with the Planner focused. Nothing is sent: the owner types the task to the Planner.

**Hand-overs.** When an agent's turn ends, Nexum stores a pending hand-over to the template's next role. Its text is the reply of that turn (all CLI text after the last user message). A Builder's hand-over also carries the worktree's changes: the card lists the changed files, and on send the diff (`git::diff_for_message`, the diff against HEAD plus untracked paths, capped at 60 KB) is appended. A newer turn of the same agent replaces its pending hand-over. The card (under that agent's last reply) has Send, Edit (the text), Another agent (the other two roles), Dismiss. Sending delivers the text to the receiving agent as a normal message marked "From <role>" (a new optional `from` on the stored user message); the receiving agent's brief goes first if it is its first message.

**Automatic mode.** A round is one Builder → Reviewer hand-over. With automatic mode on, a hand-over is sent without a card while the team has made fewer reviews than its limit. The Reviewer's findings after the last allowed review, a turn that ended with an error, or a send that fails become a card. Permission questions stop an agent's turn anyway, so the team waits for the owner there.

**Sidebar and states.** Under each project, a Teams section lists active teams with their agents (role, account color, state). An agent is "waiting" with a permission question, "hand-over" with a pending hand-over, "working" while its CLI runs, else idle; the team line shows "waiting for you" when any agent needs the owner. Team agents are not repeated in the Sessions list. Clicking the team opens its three-pane layout; clicking an agent opens that session as usual.

**Ending.** A team is active while its worktree exists. Deleting the worktree (existing action) ends it; its sessions then show in Sessions like any other, and the team rows are deleted.

**Storage.** New tables `teams` (id, project_id, name, auto, max_rounds, reviews, created_at), `team_agents` (team_id, session_id, role), `team_handovers` (id, team_id, from_role, to_role, text, with_diff, created_at; one per sender). Not synced.

**Backend shape.** A `teams` module (storage + template), Tauri commands (create, list, send hand-over, dismiss), and a watcher task that subscribes to the session service's event feed (as the phone link does) to create hand-overs on turn end and send automatic ones. Sends started by Nexum use the same `session://event` sink as phone sends, so open chats keep streaming.

## Left to the builder

Component structure, exact copy (en and es), the three-pane layout's CSS, and how the card's Edit box looks within the mockup's style.
