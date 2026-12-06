# Phase 1d: Worktrees and the Git Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give sessions their own git worktree on a `nexum/…` branch (pre-selected when another session is active on the project), add the right panel's Changes tab (status, commit, "Write with Claude", pull, push, worktree card), and show diff counts per project in the sidebar.

**Architecture:**

- **Backend:** a new `git` module runs the user's `git` CLI for everything: reads, commits, pull, push and worktrees. There is no git2 (owner's decision). Every git call has a timeout and `GIT_TERMINAL_PROMPT=0`, so it never waits for input. Git commands take a session or project id, never a path from the frontend. The backend works out the folder: the session's worktree, else the project.
- **Worktrees:** creating a session with `useWorktree` makes `<data_dir>/worktrees/<uuid>` on a new branch from HEAD. The chat and CLI view already run in `worktree_path`. Deleting a worktree removes the checkout and its branch.
- **"Write with Claude":** a one-shot `claude -p` with the session's account, in the session's folder, with the diff on stdin. The session's conversation is not touched (owner's decision).
- **Frontend:**
  - The store keeps git status per folder target and diff counts per project. It refreshes them after each turn end and each git action, on window focus, and every 10 s while the window is visible (owner's decision; no file watcher).
  - The right panel sits to the right of the pane grid and follows the focused pane.

**Tech Stack:** Rust (Tauri 2 commands, tokio::process), React 19 + TypeScript, Zustand, Vitest + Testing Library. No new dependencies.

**Spec:** `docs/DESIGN.md`:

- §6: Worktree creation; Worktree when another session is active; Worktree base, non-git projects, cleanup; Git panel.
- §7: `git/`.
- §9: phase 1.

Mockups: `.superpowers/mockups/phase1.html` (main window, right panel) and `.superpowers/mockups/phase1d.html` (draft worktree option, non-git notice, worktree card). Both are git-ignored.

**Owner decisions (2026-12-06):**

- git CLI only.
- "Write with Claude" is a separate one-shot run.
- Commit includes all changes.
- Refresh on events plus every 10 s.

**Engineer's calls for the owner to check while reading:**

1. **Where worktrees live:** `<Nexum data dir>/worktrees/<uuid>`, outside the project, so the project folder never fills with checkouts.
2. **Branch name:** `nexum/<slug of the session title>`, e.g. `nexum/fix-path-on-finder-launch`, with `-2`, `-3` and so on when it is taken.
3. **"Another session is active":** another session of the project is running or idle (it has a live chat process), or has its CLI view open.
4. **Deleting a worktree:**
   - It is refused while the session is running or its CLI view is open.
   - It asks first. Uncommitted changes and unmerged commits on the branch are lost.
   - After deletion, the session's history stays. Its next message starts a fresh conversation in the project folder (the CLI keeps conversations per folder, so the old one can't be resumed there).
5. **Push without an upstream** runs `git push -u origin HEAD`. **Pull** runs `git pull --ff-only`, so it never creates merge commits on its own.

## Global Constraints

- **CLAUDE.md rules 1–6:**
  - Every visible string comes from `src/i18n/en.json` and `es.json`.
  - Nothing reads CLI credentials or git credentials. Git handles its own auth through the user's credential helper. Nexum only sets `GIT_TERMINAL_PROMPT=0`, so a missing login fails with git's message instead of hanging.
  - Account switching is manual.
  - Everything works on macOS, Windows and Linux: paths through `std::path`, `CREATE_NO_WINDOW` for git on Windows, and no shell in between (git is spawned directly with an argument list).
- **Folders:** the frontend never sends a folder path to a git command.
- **Look:** the mockups.
  - Right panel: 300px with tabs Agent · Changes · Files. Agent and Files are placeholders.
  - Changes tab: branch in mono, commit box, amber Commit, "✦ Write with Claude", "⌄ Changes N" list (file name, folder in faint, status letter in mono; amber for M, green for ?/A, red for D), the ahead/behind line, ↓ Pull and ↑ Push, then the worktree card.
- **Code style:** a header comment in every file, doc comments on every item, English only. Commits are Conventional Commits ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Gate before each commit:** `bun run lint`, `bunx tsc --noEmit`, `bun run test`; for backend changes also `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`. Visible tasks end with a screenshot compared against the mockups.
- **Git in tests:** git tests make throwaway repos in temp folders. They set the identity through `GIT_AUTHOR_NAME/EMAIL` and `GIT_COMMITTER_NAME/EMAIL` on the child process, never through global config.

## Review Focus

1. **git missing from PATH:** every git command fails with `git.missing`, the panel says so, and the rest of the app works. (Task 1 `missing_git_is_reported`.)
2. **Pull or push that needs a login, or a remote that never answers:** the call fails within its timeout (60 s for pull/push, 10 s for reads) with git's own message. It never hangs the panel. (Task 1 `git_never_prompts`, which checks `GIT_TERMINAL_PROMPT=0` on the built command.)
3. **A worktree requested in a repo with no commits (unborn HEAD), or worktree creation failing:** no session row is created, the error shows, and no half-made folder or branch is left. The draft disables the worktree option when HEAD has no commit. (Task 2 `failed_worktree_creates_no_session`.)
4. **Deleting a worktree whose session is running or in the CLI view:** refused with `session.busy`. Nothing is removed. (Task 2 `delete_worktree_refuses_busy_session`.)
5. **Paths with spaces and non-ASCII characters (data dir, project folder, file names):** status parsing uses `-z`, so names with spaces, quotes or `é` show exactly. Worktree paths are passed as arguments, not through a shell. (Task 1 `status_handles_odd_names`; Task 2 `worktree_in_folder_with_spaces`.)

---

### Task 1: Backend git module, status, commit, pull, push

**Files:**

- Create: `src-tauri/src/git/mod.rs`, `src-tauri/src/git/status.rs`
- Modify: `src-tauri/src/lib.rs`, `src-tauri/src/commands.rs`, `src-tauri/src/sessions/service.rs` (ServiceError), `src/lib/api.ts`, i18n files
- Test: in-file tests

**Interfaces:**

- **Produces (Rust):**
  - **`git::GitError`:** `Missing`, `NotRepo`, `Failed(String)` (git's trimmed stderr), `Timeout`. Codes: `git.missing`, `git.not_repo`, `git.failed`, `git.timeout`. `ServiceError::Git(GitError)` maps to the same codes.
  - **`git::command(dir: &Path, args: &[&OsStr]) -> tokio::process::Command`:**
    - `git` from PATH, run in `dir`;
    - `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0` (reads don't take locks);
    - `LC_ALL=C`, so output can be parsed;
    - `CREATE_NO_WINDOW` on Windows;
    - `kill_on_drop`.
  - **`git::run(dir, args, timeout: Duration) -> Result<String, GitError>`:** stdout on exit 0, else `Failed(stderr)`. A spawn `NotFound` gives `Missing`. Constants `READ_TIMEOUT = 10 s` and `NETWORK_TIMEOUT = 60 s`.
  - **`git::is_repo(dir) -> Result<bool, GitError>`:** `rev-parse --is-inside-work-tree`. `false` on the not-a-repo error.
  - **`git::init(dir)`.**
  - **`git::status::GitStatus`** (camelCase): `{ branch: Option<String>, upstream: Option<String>, ahead: u32, behind: u32, hasCommits: bool, files: Vec<ChangedFile> }`. `ChangedFile { path: String, code: char }` holds one letter: `M`, `A`, `D`, `R`, `U` (conflict) or `?`. Renames show the new path.
  - **`git::status::parse(porcelain_v2_z: &str) -> GitStatus`:** pure, from `git status --porcelain=v2 --branch -z`.
    - `# branch.oid (initial)` means `hasCommits = false`.
    - `# branch.head (detached)` means `branch = None`.
    - `# branch.ab +A -B` gives ahead and behind.
    - For changed entries, use the worktree letter if set, else the index letter.
  - **`git::status(dir) -> Result<Option<GitStatus>, GitError>`:** `None` when the folder is not a repo.
  - **`git::DiffCounts { added: u32, removed: u32, untracked: u32 }`** and **`git::diff_counts(dir) -> Result<Option<DiffCounts>, GitError>`:**
    - `diff --numstat -z HEAD` (or against the empty tree when there are no commits);
    - binary files (`-`) count 0;
    - `untracked` comes from `status`.
  - **`git::commit_all(dir, message: &str)`:** `add -A`, then `commit -F -` with the message on stdin, so newlines and quotes survive.
  - **`git::pull(dir)`:** `pull --ff-only`.
  - **`git::push(dir)`:** runs `push_args(upstream)`. **`git::push_args(upstream: Option<&str>) -> Vec<&'static str>`** gives `["push"]` or `["push", "-u", "origin", "HEAD"]`.
  - **Commands** (each resolves the folder in Rust; for a target, `sessionId` wins over `projectId`):
    - `git_status(sessionId?, projectId?) -> Option<GitStatus>`
    - `git_counts(projectId) -> Option<DiffCounts>` (the project folder only)
    - `git_commit(sessionId?, projectId?, message)` (an empty trimmed message gives `git.empty_message`)
    - `git_pull(...)`, `git_push(...)`
    - `git_init(projectId)`
- **Produces (TS):** types `GitStatus`, `ChangedFile`, `DiffCounts`, `GitTarget = { sessionId: string } | { projectId: string }`, and the wrappers `gitStatus(target)`, `gitCounts(projectId)`, `gitCommit(target, message)`, `gitPull(target)`, `gitPush(target)`, `gitInit(projectId)`. i18n `errors.git.*`.

- [ ] **Step 1: Write the failing tests:**

```rust
#[test] fn parse_reads_branch_ahead_behind_and_files()   // fixture string: head main, upstream origin/main, ab +2 -1, "1 .M …", "? new.txt", "2 R. … old\0new"
#[test] fn parse_unborn_and_detached()                   // "# branch.oid (initial)" → hasCommits false; "(detached)" → branch None
#[test] fn status_handles_odd_names()                    // temp repo: files "a b.txt", "é.md", "it's.rs" (no `"`: Windows forbids it) → exact paths in files
#[tokio::test] async fn not_a_repo_is_none()             // status(tempdir) == Ok(None); diff_counts == Ok(None)
#[tokio::test] async fn counts_tracked_and_untracked()   // commit "a\nb\n", change to "a\nc\nd\n", add one untracked file → {added: 2, removed: 1, untracked: 1}
#[tokio::test] async fn commit_all_includes_untracked()  // after commit_all, status.files is empty and log has the message with its newline
#[test] fn push_without_upstream_sets_it()               // push_args(None) == ["push","-u","origin","HEAD"]; push_args(Some("origin/main")) == ["push"]
#[test] fn git_never_prompts()                           // command(...) env has GIT_TERMINAL_PROMPT=0
#[tokio::test] async fn missing_git_is_reported()        // run with PATH set to an empty temp dir on the child (test-only helper `run_with_path`) → GitError::Missing
```

- [ ] **Step 2: Run them.** Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the interfaces above, register the commands, and add TS wrappers and i18n (`errors.git.missing` "Git isn't installed, or Nexum can't find it.", `not_repo`, `failed` "Git couldn't do that. Details are in the Changes panel.", `timeout`, `empty_message`). `Failed(stderr)` reaches the frontend in `ApiError.message`; the Changes tab shows it (Task 5).
- [ ] **Step 4: Run** the gate. Expected: green.
- [ ] **Step 5: Commit** `feat(git): status, diff counts, commit, pull and push through the git CLI`

---

### Task 2: Worktrees for sessions

**Files:**

- Create: `src-tauri/src/git/worktree.rs`
- Modify: `src-tauri/src/sessions/mod.rs` (`NewSession.use_worktree`, `sessions::clear_worktree`), `src-tauri/src/sessions/service.rs`, `src-tauri/src/commands.rs`, `src/lib/api.ts`, i18n files
- Test: in-file tests, `tests/session_service.rs`

**Interfaces:**

- **Consumes:** Task 1 `git::run` and `GitError`.
- **Produces (Rust):**
  - **`git::worktree::branch_name(title: &str, taken: impl Fn(&str) -> bool) -> String`:** `nexum/` plus a slug: lowercase ASCII letters, digits and `-`; other runs become one `-`; trimmed; at most 40 characters; `session` when empty. Then `-2`, `-3`, … while `taken`.
  - **`git::worktree::add(repo: &Path, path: &Path, branch: &str)`:** `worktree add -b <branch> <path> HEAD`.
  - **`git::worktree::remove(repo: &Path, path: &Path, branch: &str)`:** `worktree remove --force <path>`, then `branch -D <branch>`, then `worktree prune`. A path that no longer exists is not an error.
  - **`NewSession.use_worktree: bool`** (`#[serde(default)]`).
  - **`SessionService::create(new: NewSession, data_dir: &Path) -> Result<Session, ServiceError>`:**
    - With `use_worktree`: make `<data_dir>/worktrees/<uuidv7>`, choose the branch (`taken` = `rev-parse --verify --quiet refs/heads/<name>` succeeds), add the worktree, then create the row with `worktree_path` and `branch`.
    - If the row insert fails, remove the worktree and branch again.
    - Without it, the same as `sessions::create`.
    - `sessions_create` now calls this.
  - **`SessionService::delete_worktree(id)`:**
    - `ServiceError::Busy(id)` (code `session.busy`) while the session's process is live or its CLI view is open.
    - Otherwise: `worktree::remove`, then `sessions::clear_worktree` (sets `worktree_path`, `branch` and `cli_session_id` to NULL; the conversation lived in the removed folder, so it can't be resumed).
    - Command `sessions_delete_worktree(id)`.
- **Produces (TS):** `NewSession.useWorktree?: boolean`, and `sessionsDeleteWorktree(id)`.

- [ ] **Step 1: Write the failing tests:**

```rust
#[test] fn branch_name_slugs_and_dedupes()      // "Fix PATH on Finder launch!" → "nexum/fix-path-on-finder-launch"; "¿Qué?" → "nexum/qu"; "" → "nexum/session"; taken first → "-2"; 60-char title ≤ 46 total
#[tokio::test] async fn worktree_add_and_remove_round_trip()   // repo with one commit → add → path has the file, branch exists → remove → path gone, branch gone
#[tokio::test] async fn worktree_in_folder_with_spaces()       // data dir "N exum é" → add/remove work
// tests/session_service.rs
#[tokio::test] async fn create_with_worktree_records_path_and_branch()  // then send → fake CLI argv log shows cwd = worktree (FAKE_CLI_CWD_LOG or current_dir in argv log)
#[tokio::test] async fn failed_worktree_creates_no_session()   // unborn repo + use_worktree → Err(git.failed); sessions::list empty; data_dir/worktrees has no entries
#[tokio::test] async fn delete_worktree_refuses_busy_session() // send (hang fixture) → delete_worktree → session.busy, folder still there; open_cli → same
#[tokio::test] async fn delete_worktree_clears_session_fields() // stopped session → delete → worktree_path, branch, cli_session_id None; folder gone
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** If the fake CLI does not log its working folder yet, add `FAKE_CLI_CWD_LOG` to `examples/fake_cli.rs`.
- [ ] **Step 4: Run** the gate. Expected: green.
- [ ] **Step 5: Commit** `feat(sessions): optional git worktree per session on a nexum/ branch`

---

### Task 3: "Write with Claude"

**Files:**

- Modify: `src-tauri/src/adapters/mod.rs` (trait), `src-tauri/src/adapters/claude.rs`, `src-tauri/src/git/mod.rs` (`diff_for_message`), `src-tauri/src/sessions/service.rs`, `src-tauri/src/commands.rs`, `src-tauri/examples/fake_cli.rs` if needed, `src/lib/api.ts`
- Create: `src-tauri/tests/fixtures/claude/commit_message.txt` (plain text: `Fix PATH lookup when launched from Finder\n\nRead the login shell's PATH at startup.`)
- Test: in-file tests, `tests/session_service.rs`

**Interfaces:**

- **Produces:**
  - **`AgentAdapter::one_shot(&self, account: &AccountRef, dir: &Path, prompt: &str, stdin: &str) -> Result<String, AdapterError>`** (async).
  - **Claude:** runs `one_shot_args(prompt)` = `["-p", prompt, "--output-format", "text"]`, with `child_env`, `dir` as the working folder, `stdin` piped in, and a 120 s timeout. It returns the trimmed stdout.
  - **`git::diff_for_message(dir) -> Result<String, GitError>`:** `git diff HEAD` (the empty tree when unborn), plus `Untracked files:` and their paths. It is cut to 60 000 bytes on a char boundary, with a final `[diff truncated]` line.
  - **`SessionService::write_commit_message(id) -> Result<String, ServiceError>`:** uses the session's account and folder.
    - The prompt is the constant `COMMIT_PROMPT`: "Write a git commit message for the changes on stdin. Use the Conventional Commits format: a subject line of at most 72 characters, a blank line, then a short body if useful. Reply with the message only."
    - With no changes, it returns `git.no_changes` without starting the CLI.
  - **Command `git_write_message(sessionId) -> String`**, and the TS wrapper `gitWriteMessage(sessionId)`.

- [ ] **Step 1: Write the failing tests:**

```rust
#[test] fn one_shot_args_use_print_mode_and_text()
#[tokio::test] async fn diff_for_message_is_truncated()          // 70 KB change → len ≤ 60_000 + marker, ends with "[diff truncated]"
// tests/session_service.rs
#[tokio::test] async fn write_commit_message_returns_cli_text()  // fixture commit_message.txt → exact text; stdin log contains the diff
#[tokio::test] async fn write_commit_message_without_changes()   // clean repo → git.no_changes, fake CLI never ran (count file absent)
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the gate. Expected: green.
- [ ] **Step 5: Commit** `feat(git): write a commit message with the session's CLI`

---

### Task 4: Store: git state, refresh, worktree choice, right panel

**Files:**

- Modify: `src/stores/app.ts`, `src/stores/app.test.ts`
- Create: `src/features/changes/useGitRefresh.ts` (+ test)

**Interfaces:**

- **Consumes:** the Task 1–3 wrappers.
- **Produces:**
  - **State:**
    - `git: Record<string, GitStatus | null | "loading">`, keyed by `targetKey(target)` = `"s:<id>"` or `"p:<id>"`;
    - `gitOutput: Record<string, string>` (the last git error text per target, shown in the panel);
    - `counts: Record<projectId, DiffCounts | null>`;
    - `rightPanel: boolean` (kept in localStorage under `nexum.rightPanel`, default true);
    - `draft.useWorktree: boolean | null` (null means use the default).
  - **`export function panelTarget(state): GitTarget | null`:** the focused pane's session, else a draft's project, else the active project; null for terminals and commands with no project.
  - **`export function anotherActive(state, projectId): boolean`:** some session of the project is `running` or `idle`, or has `running["cli:"+id]`.
  - **`export function worktreeDefault(state, projectId): boolean`:** `anotherActive(...)` and the project is a repo with commits (from `git["p:"+id]`).
  - **Actions:**
    - `refreshGit(target)`, `refreshCounts(projectId?)` (all projects when omitted);
    - `commit(target, message): Promise<boolean>`, `pull(target)`, `push(target)` (each refreshes status and counts after, and stores the error text in `gitOutput`);
    - `initGit(projectId)`;
    - `writeMessage(sessionId): Promise<string | null>`;
    - `deleteWorktree(sessionId)`;
    - `toggleRightPanel()`.
  - **Changed behavior:**
    - `createFromDraft` sends `useWorktree: draft.useWorktree ?? worktreeDefault(...)`.
    - A `turn_end` event refreshes the session's target and its project's counts.
  - **`useGitRefresh()`:** one hook, mounted once in `Shell`. On mount, on `window` focus and every 10 s while `document.visibilityState === "visible"`, it refreshes `panelTarget` (when the panel is open) and every project's counts.

- [ ] **Step 1: Write the failing tests:**

```ts
test("turn_end refreshes the session's git status and project counts");
test("worktree is pre-selected only when another session is active in a repo with commits");
test("draft sends its explicit worktree choice over the default");
test("commit failure keeps git's text for the panel and refreshes nothing else");
test("panel follows the focused pane"); // session pane → {sessionId}; draft → {projectId}; terminal → active project
// useGitRefresh.test.ts (fake timers)
test("refreshes every 10 s while visible and on focus, not while hidden");
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the gate. Expected: green.
- [ ] **Step 5: Commit** `feat(app): git status, diff counts and worktree choice in the store`

---

### Task 5: Right panel and Changes tab

**Files:**

- Create: `src/features/changes/{RightPanel,ChangesTab,ChangedFiles,WorktreeCard,DeleteWorktreeDialog}.tsx`, tests `ChangesTab.test.tsx`, `WorktreeCard.test.tsx`
- Modify: `src/features/shell/Shell.tsx` (panel right of `main`; mounts `useGitRefresh`), `src/features/shell/Titlebar.tsx` and the non-mac bar in `PaneGrid.tsx` (a panel toggle button next to `LayoutSwitch`), `src/components/icons.tsx`, i18n files

**Interfaces:**

- **Consumes:** Task 4 store.
- **Behavior:**
  - **`RightPanel`:** 300px, `border-l border-line bg-panel`. Tabs Agent · Changes · Files; Agent and Files show `changes.soon`. Hidden when `rightPanel` is false.
  - **`ChangesTab` for `panelTarget`:**
    - not a repo: the notice and **Initialize git** (`initGit`), as in mockup C;
    - otherwise:
      - the branch (`⑂ name`, or `changes.detached`);
      - a commit textarea and **Commit** (disabled when the message is empty or there are no files);
      - **✦ Write with Claude** (sessions only, uses the account's CLI name; disabled while running; fills the textarea);
      - `⌄ Changes N` with `ChangedFiles`;
      - the ahead/behind line: `changes.upToDate`, `changes.toPush` (↑ n) and/or `changes.toPull` (↓ n), or `changes.noUpstream`;
      - **Pull** and **Push**;
      - the last git error text in a small mono box with a ✕.
  - **`ChangedFiles`:** the file name, its folder in faint, and the letter (amber M/R/U, green A/?, red D). Paths split on `/`, which git uses on every OS.
  - **`WorktreeCard`:**
    - for a session in a worktree: the mockup D text and **Delete worktree…** (disabled with tooltip `changes.stopFirst` while busy), which opens `DeleteWorktreeDialog` (what is lost; Delete / Cancel; calls `deleteWorktree`);
    - for a session in the project folder while `anotherActive`: the mockup 1 text;
    - nothing otherwise.

- [ ] **Step 1: Write the failing tests:**

```tsx
test("not a repo shows the init offer");
test("commit is disabled without a message or without changes");
test("write with Claude fills the message");
test("files show name, folder and status letter"); // "src/a b/é.ts" + "M" → "é.ts", "src/a b", "M"
test("delete worktree asks first and is disabled while the session runs");
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the gate. Then take a screenshot in the browser pane with a fake backend (as in 1c): a worktree session with three changes, ↑1, and the worktree card. Compare it with mockup D.
- [ ] **Step 5: Commit** `feat(changes): right panel with the Changes tab`

---

### Task 6: Worktree option in the draft, sidebar diff counts

**Files:**

- Modify: `src/features/chat/Composer.tsx` (+ test), `src/features/chat/ChatView.tsx`, `src/features/sidebar/ProjectGroup.tsx`, `src/features/sidebar/Sidebar.tsx`, i18n files

**Interfaces:**

- **Consumes:** Task 4 store (`worktreeDefault`, `anotherActive`, `draft.useWorktree`, `counts`, `git`, `initGit`).
- **Behavior:**
  - **Draft composer:** a pill after the mode pill. It reads `⑂ New worktree` (amber when on) or `⑂ Same folder`, and clicking toggles `draft.useWorktree`.
    - Disabled with a tooltip when the project is not a repo or has no commits (`chat.worktreeNeedsCommit`).
    - When off while `anotherActive`: the amber warning line above the composer (mockup B).
    - When the project is not a repo: the mockup C notice with **Initialize git** above the composer.
    - Saved sessions show no pill (their folder is fixed).
  - **ProjectGroup heading:** on the right, `+A −R` in mono (green and red) when there are changes, `changes.clean` in faint when there are none, nothing for non-git folders or before the first reading. Untracked files count in the tooltip (`sidebar.untracked`).

- [ ] **Step 1: Write the failing tests:**

```tsx
test("draft shows the worktree pill on by default when another session is active");
test("turning the worktree off while another session is active shows the warning");
test("not a repo shows the init notice and no pill");
test("project heading shows diff counts or clean");
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the gate. Then take screenshots of the draft (pill on, then off with the warning) and of the sidebar counts, and compare them with mockups A and B and the main window.
- [ ] **Step 5: Commit** `feat(chat): worktree option for new sessions and diff counts in the sidebar`

---

### Task 7: Finish

- [ ] **Step 1:** Update the `docs/DESIGN.md` §9 status: phase 1 built, plus the 1d choices (owner decisions and the engineer's calls above, as accepted). In §6 "Worktree creation", replace "git2 for reads" with "git CLI for everything (owner's decision)". In the stack table, remove git2 from the backend row. Check that both i18n files have the same keys (existing test).
- [ ] **Step 2: Full gate** three times; CI green on macOS, Windows and Linux.
- [ ] **Step 3: Commit** `docs: phase 1d worktrees and git panel`
