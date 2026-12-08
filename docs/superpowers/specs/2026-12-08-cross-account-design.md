# Cross-account: hand off, compare, account icons

Module 6 of PROMPT.md. Approved mockup: `.superpowers/mockups/phase8-cross-account.html` (not committed).

## Why

People run several accounts because each has its own limits. When one runs out mid-task they move the work to another account by hand (switching is always manual, rule 3). They also want to see how two accounts or two CLIs answer the same prompt.

## Goals

1. **Hand off** a chat to any other account, on any CLI.
   - The new account's CLI summarizes the old chat in a one-shot run. This reuses the "Continue here" machinery, with a prompt that says "another account".
   - A new chat opens in the same project, with the summary in its composer. Nothing is sent until the user presses Send.
   - If the old chat had a worktree, the new chat uses the same worktree and branch.
   - The old chat stores `handed_to` (the new session's id) and shows "Handed off to {account} · Open" above its composer. It stays usable.
2. **Compare** one prompt in two sessions.
   - A "Compare" button in the chat header opens a dialog: account A, account B (any CLI, A defaults to the current account) and the prompt.
   - Start creates two sessions, each in its own worktree when the project allows it, opens them in a two-pane split, and sends the prompt to both.
   - While the compare is open, a bar under the split replaces the two panes' composers. It has "Ask both…", **Send to both** and **Stop both**, plus × to close it. Closing it gives each pane its own composer back: they are ordinary chats.
3. **An icon per account.** The account dialog gets a 16-icon picker; "Aa" (no icon) keeps the initial. The icon shows in the rail ring, the chat header chip and the hand-off menu. It syncs like the color.

## Non-goals

- More than two compare panes.
- Automatic hand-off when a limit is hit (rule 3).
- Carrying the CLI's own conversation across. Only a text summary moves.

## Decisions

- Hand-off menu: every account except the current one, grouped by CLI, each showing its 5-hour use from the latest usage reading (nothing when there is none).
- A shared worktree can't be deleted while any chat using it runs or has its CLI view open. Deleting it clears it from every chat that uses it.
- `handed_to` and `icon` are synced fields. Older records without them decode as None.
- Compare state lives in memory only. Restarting the app leaves two ordinary chats.

## Left to the builder

- The icon set: 15 plain Unicode glyphs plus "Aa", so no icon dependency.
- Where the compare bar sits when the split shows other panes: it shows only while both compare sessions are in the active layout.
