# Right panel: Files and Agent tabs

The right panel's Agent and Files tabs were placeholders. The owner chose them as the next step (before IDE mode) and approved the mockup on 2026-12-09.

## Files tab

- The focused session's folder (its worktree if it has one), or the project's folder for a draft: the same list the composer's `@` menu uses (`git ls-files -co --exclude-standard`, capped at 20,000).
- A tree, folders first, closed at first; a filter box switches to a flat list ranked like the `@` menu.
- Git status letters from the Changes tab's status (M, A, D, U for untracked or conflicted). The list is re-read when the set of changed files changes, so new and deleted files show up.
- Clicking a file adds `@path` to that session's composer (owner's choice). ↗ opens the file in the OS default app (`open_project_file`, which refuses absolute paths and anything that resolves outside the folder).
- A folder that isn't a git repository gets a note instead of a list.

## Agent tab

- Read-only. For the focused session: account, model (the CLI's reported model, else the chosen one), effort, permission mode, branch; context use from the last turn; turns, API cost equivalent ($ and € at the Limits screen's rate), distinct files edited; the account's 5-hour and weekly percentages; tool uses, most used first.
- Model, effort and permissions are still changed in the composer.
- Anything else focused (a terminal, a draft, nothing) shows an empty state.

## Approaches

- File click: `@` plus open (chosen), a read-only preview inside Nexum (more work, overlaps IDE mode), or open only.
- The Files tab reuses the `@` menu's file list rather than walking the folder, so non-git folders get no list.

## Left to later

- A file preview or editor (IDE mode).
- Sending a file to a session that is in the CLI view (its composer is hidden, so `@` does nothing there).
