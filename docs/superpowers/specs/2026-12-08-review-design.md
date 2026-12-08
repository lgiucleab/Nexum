# Review: design

Status: approved by the owner on 2026-12-08 (mockup `.superpowers/mockups/phase6-review.html`, "Build it"). The owner said "dive in with your picks"; every choice below not shown in the mockup is _Claude's call_.

## Intent

PROMPT.md module 5, first half. After an agent changes code, the user reviews the changes inside Nexum: reads each file's diff, keeps or undoes each chunk, and sends line comments back to the agent as one prompt. The second half (3-way merge, PR with `gh`) is a later phase.

## Goals

- A Review screen in the main area, opened from a **Review** button in the Changes tab or by clicking a changed file there. It covers the Changes tab's folder (the focused session's worktree, else the project).
- Left: changed files with +/− counts, `new` for untracked files, ✓ when the file is fully kept. Right: the selected file's diff in chunks.
- Per chunk: **Keep** stages it (`git apply --cached`), **Unkeep** unstages it (`git apply --cached -R`), **Undo** reverts it in the file (`git apply -R`, asks first).
- Per file: **Keep file** (`git add`), **Undo file** (restore from HEAD, or delete an untracked file; asks first).
- Clicking a line number adds a comment. "Send to <chat>" sends every comment as one prompt (file, line, the line's code) to the session the panel follows, then clears them. Only for local chats; comments live in memory only.
- Commit: when anything is kept (staged), Commit commits only the kept changes ("Commit kept changes"); otherwise it commits everything, as before.

## Non-goals

- No 3-way merge, no `gh`, no syntax highlighting, no side-by-side view, no editing in the diff, no binary diffs ("Binary file, not shown").

## Decisions

- Our own unified diff view, no Monaco (_Claude's call_): Monaco's diff editor can't stage or revert single chunks, and it is a large dependency.
- Parsing `git diff` output in Rust (`git/review.rs`). Kept chunks come from `git diff --cached` (index vs HEAD), the rest from `git diff` (files vs index). Each chunk carries its own patch (file header + chunk) that the frontend sends back to apply. A stale patch fails in `git apply` and the error shows; nothing is applied partly.
- Before the first commit there is no HEAD: kept chunks come from `git diff --cached` against the empty tree, which git does by default.
- An untracked file is one all-added chunk built from its text; Keep = `git add`, Undo = delete the file.
