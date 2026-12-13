# Background tasks: design

Status: for the owner's approval (2026-12-13). Builds on the draft
`docs/superpowers/specs/drafts/2026-12-13-background-tasks-draft.md` (what
exists to build on, test ideas) and the mockup
`docs/superpowers/mockups/background-tasks.html`. The spec wins over the
draft where they differ.

## Intent

Nexum does more and more work that no visible chat shows: prompts queued for
a reset, chats and team agents running in panes that aren't on screen, saved
commands and shells left running, one-shot runs, the background limits
reading. The Background tasks tab lists that work in one place, with its
state and the one or two actions that matter, so nothing runs (or waits for
the user) unseen.

## Owner's decisions (2026-12-13)

1. **Only off-screen work** is listed: anything Nexum started that runs or
   waits and is in no visible pane. Work already on screen is not listed.
2. **The limits reading is one quiet row:** shown while a reading runs, then
   each account's last outcome (read, skipped: folder not trusted, signed
   out). It never counts in the badge and has no actions.
3. **All projects, grouped:** every project's work, grouped by project, the
   active project first. The limits rows sit in an "Accounts" group at the
   end (they belong to no project).
4. **Stop on a team agent** stops only that agent's turn; the rest of the
   team keeps working.

## Defaults taken from the draft

- **Done rows** stay until dismissed or for 1 hour, and are not kept across
  restarts.
- **Other devices' queued prompts** are listed with "from <device>" and have
  Cancel but no Send now (the queue's existing rule).
- **Claude Code's own background shells** (`run_in_background` inside a
  chat) are not listed in v1; they belong to their chat.
- **No new notifications;** the existing queue and reply ones stay.

## What is listed

| Kind             | Source (frontend unless noted)      | Listed when                                              |
| ---------------- | ----------------------------------- | -------------------------------------------------------- |
| Queued prompt    | store `queue`                       | until sent or cancelled; a failed send stays as Failed   |
| Chat             | sessions + layouts                  | running or waiting for permission, in no visible pane    |
| Team agent       | store `teams` + sessions            | an off-screen agent running, or a hand-over waiting      |
| Command or shell | store `running` (terminal registry) | running, in no visible pane and not shown in a panel tab |
| One-shot run     | backend registry (new)              | Continue here, Hand off, Write with, Ask about this chat |
| Limits reading   | backend registry (new)              | while it runs; then the last outcome per account         |

"Visible" means in a pane of the active project's layout, or shown in the
active panel tab (a Terminal tab's shell, the Side chat tab's side chat).

## States and look

`Queued`, `Running` (clay), `Needs you` (clay: a permission question or a
hand-over), `Done` (green), `Failed` (red, with the error), `Stopped`.
Clay only for Running and Needs you. Each row: a dot, the title (one line,
truncated), the state at the right, a meta line (kind, account, age or
time), and its actions at the right of the meta line, as in the mockup.

## Actions

- **Open:** shows the task (chats, team agents in a pane, terminals in their
  pane or tab). Opening makes it visible, so its row leaves the list.
- **Stop:** interrupts a chat or agent turn; kills a command's process tree;
  cancels a one-shot.
- **Send now / Cancel:** queued prompts (the queue's existing actions).
- **Retry:** a failed queued send (`queueRetry`).
- **Dismiss:** removes a Done or Failed row.

## Approach: hybrid

Chosen in the draft and confirmed by the owner's answers.

- **Frontend selector** over what the store already holds (queue, sessions,
  layouts, teams, running terminals) for those kinds. No duplicated state.
- **A small backend registry** (`src-tauri/src/tasks/`) only for jobs the
  frontend can't see today: one-shot runs and the limits reading. A `Vec`
  behind a mutex with register / update / finish, each change emitted as
  `tasks://changed`; one-shots keep a cancel handle so Stop works. Finished
  entries leave the registry after 1 hour.
- The panel merges both into one list, grouped and sorted.

## The tab

- **Kind:** `tasks` joins the tab kinds, like `sidechat`. It is in the +
  card and the in-panel menu below the divider, after Side chat, with no
  shortcut (as in the Claude app).
- **Badge:** the item in the + card and the tab show a count of Running
  plus Needs you rows, and the clay colour when any needs you. No count for
  Queued, Done, Failed or the limits rows.
- **Empty state:** one line saying nothing is running in the background.

## Non-goals

Starting new kinds of background work (scheduled prompts, automatic retries
on limits, account rotation: rule 3), a log viewer for commands, syncing the
list across devices beyond what the queue already syncs.

## Left to the builder

The exact copy in en and es, the empty state's wording, the meta line's
order, and how ages are written.

## Tests

- Selector: an on-screen running chat is not listed; an off-screen one is; a
  pending permission makes Needs you; a shell shown in a Terminal tab is not
  listed; groups put the active project first and Accounts last; queued
  items sort by `run_after`; other devices' items have no Send now.
- Registry (Rust): register, update, finish, cancel, expiry after 1 hour;
  the limits reading registers and finishes on every outcome and skip;
  events in order.
- Stop: a command's whole process tree ends; a chat turn is interrupted; a
  team agent's Stop leaves the other agents running; a one-shot cancels.
- Tab: `tasks` is saved and restored; the badge counts only Running and
  Needs you; clay only on those; every string in en and es.
