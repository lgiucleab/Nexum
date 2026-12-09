# IDE mode

Module 3 of the plan. The owner chose, on 2026-12-09: a third pane view (Chat · CLI · IDE) and an editor that saves; the mockup was approved as shown.

## What it is

- Each pane's view switch becomes Chat · CLI · IDE. The IDE view works on the session's folder (its worktree, if it has one). It replaces the transcript and composer; the agent's running turn carries on.
- Left: the same file tree as the Files tab (git letters, filter). A click opens the file in a tab.
- Centre: Monaco, bundled with Nexum (workers included, no CDN) and loaded the first time an IDE view opens. One model per file, language from the file name. ⌘S / Ctrl+S saves; an amber dot marks unsaved tabs.
- The agent's changes: open files are re-read whenever the session's git status is refreshed (after each turn and every 10 s). A clean tab reloads; a tab with unsaved edits shows "Load theirs / Keep mine".
- Bottom dock: a shell in the session's folder, and a preview of a localhost address. The preview takes the last localhost URL the shell printed, or one typed in; ↻ reloads, ↗ opens it in the browser. Side by side when the pane is wide, tabs when narrow.
- Open tabs and the preview address last while the app runs; a restart opens sessions in the chat view (like the CLI view).

## Safety

- Reads, saves and opens go through `files::resolve`: relative paths only, nothing that resolves outside the folder, and nothing in a CLI's own folders (`~/.claude`, `~/.codex`, `~/.gemini`, OpenCode's config and data folders, every account folder, Nexum's data folder) or the `.claude*` files in the home folder (rule 2). Files over 2 MB and binary files don't open. Saving only overwrites existing files.
- The CSP now allows workers from the app and `blob:`, fonts from `data:`, and frames from `http://localhost:*` and `http://127.0.0.1:*` only. The preview iframe is sandboxed (scripts, same origin, forms, popups, modals).
- "Open in browser" accepts https links and `http://localhost` / `http://127.0.0.1`.

## Approaches

- Placement: third pane view (chosen) or a whole-window project IDE.
- Editing: edit and save (chosen) or read-only.
- Detecting the agent's changes: re-read on git refresh (chosen; no file watcher, as in phase 1d) or a file watcher.

## Left to later

- New files, renames and deletes from the tree; search across files.
- A resizable dock.
- Restoring tabs after a restart.
