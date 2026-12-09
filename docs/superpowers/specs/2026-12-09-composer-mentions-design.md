# Composer: `@` file picker and `/` command menu

Module 2 leftovers. Plan mode already exists (the composer's permission pill has
"Plan"), so this covers the two missing pieces.

## Intent

Point Claude at project files and run your commands and skills from the chat
composer, the way you would in the terminal, without typing paths or names from memory.

## Approaches

- **Files.** (A, chosen) `@` opens a searchable list of project files; picking one
  inserts `@path` and Claude reads the file itself, so it always sees the current
  version and Nexum never opens file contents. (B) Paste the file's contents
  into the prompt: costs context on every send and duplicates what Claude reads
  anyway. (C) Drag files from Finder: can come later, on top of A.
- **Commands.** (A, chosen) Use the list the CLI reports itself (`slash_commands` in
  its start-up event). (B) Nexum scans the command and skill folders itself: this
  duplicates the CLI's rules (plugins, scopes, precedence) and drifts from them.

## Design

- **File list:** `git ls-files -co --exclude-standard` in the session's folder
  (its worktree, when it has one), run with the user's `git`. This includes
  tracked files plus untracked files that aren't ignored. Not a git repository →
  empty list and a hint. Capped at 20 000 paths.
- **`@` picker:** typing `@` at the start of a word opens a popover above the
  composer. Typing filters the list: a case-insensitive subsequence match, with
  matches in the file name ranked first. It shows at most 50 rows.
  - ↑/↓ moves the selection; Enter or Tab inserts `@path ` (paths with spaces are
    quoted as `@"a b.md"`); Esc closes.
  - The list is read once when the picker opens and kept while it stays open.
- **Command list:** the adapter adds the `slash_commands` names to `SessionStarted`
  (not `terminal_slash_commands`, which only work in the terminal UI). The store
  keeps the latest list per account in memory, so a new session's menu works
  before its first reply if that account has run once since Nexum started.
- **`/` menu:** typing `/` as the first character opens the same popover with
  the commands. Names with a `:` show the part before it (the plugin) dimmed.
  Skills (also in the event's `skills`) get a "skill" tag. Picking one inserts
  `/name `. With no list yet: "Commands appear after this account's first
  message."
- Nothing is sent or run by picking: the text is only inserted into the composer.

## Non-goals

Images, files from outside the project, contents inlined in the prompt,
descriptions for commands (the CLI doesn't report them), other CLIs (only
Claude has a chat adapter today).
