# Merge and PR design (Review part 2)

## Why

A chat in its own worktree finishes on a branch, but Nexum had no way to land that branch.
Conflicts could only appear from a terminal merge, and the app didn't recognise them.

## Goals

- Worktree card: **Open PR** and **Merge into <base>**.
  - Open PR pushes the branch and runs `gh pr create --fill`, then shows the link.
  - Merge into <base> runs `git merge --no-ff` in the project folder.
  - `<base>` is the project folder's current branch, which is where the worktree started.
  - Both are disabled while the worktree has uncommitted changes or its chat is running.
- **Pull and merge** next to Pull when the branch is both ahead and behind (`git pull --no-rebase`).
- Conflicts, from Nexum or a terminal:
  - Conflicted files (`git status` `u` entries) get the code `U`.
  - The Changes tab shows a "Merging X → Y" banner with **Resolve conflicts** and **Abort merge**.
- Review screen in merge mode:
  - Conflicted files are listed first.
  - Each conflict shows three columns: ours, the common base when git has it, and theirs.
  - Each conflict has **Use <ours>**, **Use both** and **Use <theirs>**. Every choice rewrites the file; when no markers are left, the file is staged.
  - **Start over** brings back the file's conflicts (`git checkout -m`).
  - Files with no markers (binary, or deleted on one side) get whole-file **Use <ours>** and **Use <theirs>**.
  - **Finish merge** (`git commit --no-edit`) is enabled once no file is conflicted. **Abort merge** runs `git merge --abort`.
  - **Ask <chat> to resolve** sends the chat of the merged branch a prompt listing the conflicted files' absolute paths.

## Non-goals

- Editing a conflict by hand (IDE mode will cover that).
- Editing the PR title and body before creating it.
- Rebase.

## Decisions

- Nexum runs its merges with `-c merge.conflictStyle=diff3`, so markers include the base. Conflicts made elsewhere may not include a base, and the parser treats it as optional.
- `gh` runs with `GH_PROMPT_DISABLED=1`. Nexum never reads its token: when gh fails, its own error is shown, and sign-in happens in a Nexum terminal (`gh auth login`).
- A merge that stops on conflicts is not an error. The command reports `conflicts: true`, and the app opens Review on the project folder.
- The merge banner names the merged ref with `git name-rev MERGE_HEAD`.
- PR links are kept in memory per session. `// shortcut`: they are lost on restart; upgrade by asking `gh pr view` when the card mounts.
