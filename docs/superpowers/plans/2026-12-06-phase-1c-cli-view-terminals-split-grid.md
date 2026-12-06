# Phase 1c: CLI View, Terminals and Split Grid Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn on the CLI half of the Chat/CLI switch (the CLI's own interactive screen in the built-in terminal, resuming the same conversation), add terminals and saved per-project commands, and let the main area hold 1, 2 or 4 panes with any session, terminal or command in each, saved per project.

**Architecture:**

- **Backend:**
  - Starts the interactive CLI in a PTY in the session's folder with the account's isolation variables. If the conversation exists it uses `--resume <id>`. If not, it uses `--session-id <new uuid>`, which it records, so chat can resume it later.
  - Opening the CLI view stops the chat process first. While the CLI view is open, the backend refuses chat sends, so two processes never write to one conversation.
  - Saved commands live in a new `commands` table, and layouts in the existing `layouts` table.
- **Frontend:**
  - A terminal registry owns every xterm instance and its PTY, so moving a pane or changing the layout never restarts a terminal.
  - The store's single `selected` becomes a per-project layout of panes. Chat actions take the session id of their pane.

**Tech Stack:** Rust (Tauri 2 commands, portable-pty, rusqlite), React 19 + TypeScript, Zustand, xterm.js, HTML drag and drop, Vitest + Testing Library. No new dependencies.

**Spec:** `docs/DESIGN.md` (§6: Chat and CLI views, Split grid, Terminal mode on a chatting session; §7 `layouts`; §9 phase 1). Approved mockup: `.superpowers/mockups/phase1.html`, both views (git-ignored).

**Owner decisions (2026-12-06):**

- After using the CLI view, the chat shows a divider ("Continued in the CLI view") and does not redraw the CLI's turns.
- Commands are saved per project, run in the project folder through the user's shell, and show a run/stopped dot.

## Global Constraints

- **CLAUDE.md rules 1–6:**
  - Every visible string comes from `src/i18n/en.json` and `es.json`.
  - Nothing reads CLI credentials. The CLI view runs the official `claude` binary with the account's isolation variables (`child_env`).
  - Account switching is manual.
  - Everything works on macOS, Windows and Linux. Shells: `$SHELL` on Unix, `%COMSPEC%` on Windows. Paths go through `std::path`.
- **One process per conversation at a time:** chat (stream-json) or CLI view (PTY), never both.
- **Look:** the mockup's "Split grid" view.
  - Pane header: 30px with a grip, badge, title and ✕.
  - Pane footer: 30px with the Chat/CLI mini switch, branch, account name and the usage meter (`31% · 3h 12m`).
  - The focused pane has an amber 1px inset ring.
  - The layout switch reads `1 · 2 · 2×2`.
  - A single-pane layout looks exactly like phase 1b: full chat header, no pane header or footer.
- **Code style:** a header comment in every file, doc comments on every item, English only. Commits are Conventional Commits ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Gate before each commit:** `bun run lint`, `bunx tsc --noEmit`, `bun run test`; for backend changes also `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`. Visible tasks end with a screenshot compared against the mockup.

## Review Focus

1. **Opening the CLI view while a chat turn is running:** the chat process is stopped before the PTY starts, and a chat send while the CLI view is open is refused with `session.in_cli_view`. (Task 1 test `chat_send_is_refused_while_cli_view_is_open`.)
2. **Moving panes, changing the layout or switching projects:** none of these restarts or kills a terminal, a running command or a CLI view. Their output is still there when they come back. (Task 2 test `detach_and_attach_keep_the_pty`.)
3. **The CLI view on a session that never chatted:** it starts with `--session-id <uuid>` and records that id, so the next chat message resumes the same conversation. (Task 1 test `cli_launch_uses_session_id_when_new`.)
4. **Dropping a session that is already in a pane into another pane:** it moves there and the old pane empties. One session never shows in two panes. (Task 3 test `placing_moves_instead_of_duplicating`.)
5. **Stale layouts:**
   - A saved layout that names a deleted session or command, or one with garbage JSON, loads as empty panes without throwing.
   - A CLI process that exits on its own (`/exit`, crash) brings its pane back to chat.
     (Task 3 tests `stale_layout_entries_become_empty_panes` and `cli_exit_returns_pane_to_chat`.)

---

### Task 1: Backend: CLI view, commands, layouts

**Files:**

- Modify: `src-tauri/src/storage/migrations.rs` (migration 3), `src-tauri/src/events.rs`, `src-tauri/src/adapters/claude.rs`, `src-tauri/src/sessions/mod.rs`, `src-tauri/src/sessions/service.rs`, `src-tauri/src/commands.rs`, `src-tauri/src/lib.rs`, `src-tauri/tauri.conf.json`
- Create: `src-tauri/src/projects/commands.rs`, `src-tauri/src/layouts/mod.rs`
- Modify: `src/lib/api.ts`, `src/lib/api.test.ts`, `src/features/chat/transcript.ts` (+ test), i18n files
- Test: in-file tests, `tests/session_service.rs`

**Interfaces:**

- **Produces (Rust):**
  - **Migration 3:** `CREATE TABLE commands (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, command TEXT NOT NULL, created_at INTEGER NOT NULL);`
  - **`projects::commands`:** `SavedCommand { id, project_id, command, created_at }` (camelCase), with `add(db, project_id, command)`, `list(db, project_id)`, `get(db, id)` and `remove(db, id)`.
  - **`layouts`:** `Layout { project_id, kind: String, panes: serde_json::Value }`, `get(db, project_id) -> Option<Layout>` and `save(db, &Layout)` (one row per project: delete then insert in one transaction). `kind` is `"single" | "two" | "grid"`, per DESIGN §7.
  - **`AgentEvent::CliView`:** stored (role `system`) when the CLI view opens, and drawn as the divider.
  - **`pub fn adapters::claude::interactive_args(session: &Session, new_id: Option<&str>) -> Vec<OsString>`:**
    - `["--resume", cli_session_id]` when the session has one, else `["--session-id", new_id]`;
    - then `--model`, `--effort` and `--permission-mode` when set.
  - **`pub fn shell_args(shell: &Path, command: &str) -> Vec<OsString>`:**
    - Unix: `["-c", command]`;
    - Windows `cmd.exe`: `["/C", command]`;
    - a shell whose file stem is `powershell` or `pwsh`: `["-NoLogo", "-Command", command]`.
  - **`SessionService::open_cli(id) -> Result<CliLaunch, ServiceError>` with `pub struct CliLaunch { pub spec: accounts::claude::LaunchSpec, pub cwd: PathBuf }`:**
    1. Stops the live chat process (`stop_live`).
    2. When the session has no `cli_session_id`, generates a UUIDv7 and records it.
    3. Sets `mode = Cli`.
    4. Stores and emits `CliView`.
    5. Marks the session as "in CLI view" (an in-memory `HashSet<Uuid>` in the service; nothing to persist, since a PTY never outlives the app).
  - **`SessionService::close_cli(id)`:** sets `mode = Chat` and clears the mark.
  - **`send` while the mark is set** fails with `ServiceError::InCliView`, code `session.in_cli_view`.
  - **Commands:**
    - `sessions_open_cli(id, cols, rows, onOutput) -> ptyId`. Its PTY exit calls `close_cli` itself, so `/exit` or a crash leaves the session in chat mode.
    - `sessions_close_cli(id)`.
    - `pty_open_shell(projectId: Option<Uuid>, cols, rows, onOutput)`, which starts in the project folder, else home.
    - `commands_list(projectId)`, `commands_add(projectId, command)`, `commands_remove(id)`.
    - `commands_run(id, cols, rows, onOutput) -> ptyId`, which runs in the project folder via `default_shell()` + `shell_args`.
    - `layouts_get(projectId)`, `layouts_save(projectId, kind, panes)`.
    - `open_pty` gains a `cwd: &Path` parameter.
  - **`tauri.conf.json` window:** `"dragDropEnabled": false`. Otherwise the webview takes drags as OS file drops, and HTML drag and drop stops working on Windows.
- **Produces (TS):**
  - matching wrappers and types (`SavedCommand`, `Layout`, the `{ type: "cli_view" }` event, the error code `session.in_cli_view`);
  - a transcript `Item` `{ kind: "cliView"; key }` with text `chat.cliDivider`.

- [ ] **Step 1: Write the failing tests**

```rust
// adapters/claude.rs
#[test] fn cli_launch_uses_session_id_when_new()     // session without cli id + Some("u-1") → ["--session-id","u-1"]; with cli id "c-9" → ["--resume","c-9"]; model/effort/mode flags appended
#[test] fn shell_args_per_shell()                    // "/bin/zsh" → ["-c","echo 'a b'"]; "C:\\Windows\\System32\\cmd.exe" → ["/C",…]; "pwsh.exe" → ["-NoLogo","-Command",…]
// projects/commands.rs, layouts/mod.rs
#[test] fn commands_round_trip_and_cascade()         // add, list, remove; removing the project removes its commands
#[test] fn layout_save_replaces_previous()           // save twice → get returns the second, one row
```

```rust
// tests/session_service.rs
#[tokio::test] async fn open_cli_stops_chat_and_records_id()     // send (process up), open_cli → process gone, mode Cli, cli id kept, CliView stored
#[tokio::test] async fn chat_send_is_refused_while_cli_view_is_open()   // open_cli then send → Err code "session.in_cli_view"; after close_cli, send works (argv has --resume)
```

```ts
// transcript.test.ts
test("cli_view events become a divider");
```

- [ ] **Step 2: Run them, and check that they fail for the right reason** (missing items).
- [ ] **Step 3: Implement.** Add `chat.cliDivider` ("Continued in the CLI view") and `errors.session.in_cli_view` to en and es.
- [ ] **Step 4: Run the full backend and frontend gates.** Expected: green.
- [ ] **Step 5: Commit** `feat(sessions): CLI view, saved commands and layouts in the backend`

---

### Task 2: Terminal registry

**Files:**

- Create: `src/features/terminals/registry.ts`, `src/features/terminals/registry.test.ts`, `src/features/terminals/TerminalView.tsx`
- Modify: `src/components/Terminal.tsx` (the sign-in dialog keeps using it; it stays one-shot)

**Interfaces:**

- **Produces:**

```ts
/** Starts a program in a PTY; returns its id. */
export type Opener = (cols: number, rows: number, ch: Channel<PtyMessage>) => Promise<string>;
export const terminals: {
  /** Starts `key` once; a second start of a live key does nothing. */
  start(key: string, open: Opener): Promise<void>;
  /** Shows the terminal inside `el` (moves the xterm DOM node; the PTY keeps running). */
  attach(key: string, el: HTMLElement): void;
  /** Takes the terminal off screen without stopping it. */
  detach(key: string): void;
  /** Kills the PTY and forgets the terminal. */
  kill(key: string): Promise<void>;
  isRunning(key: string): boolean;
  /** Called with (key, running) whenever a PTY starts or exits. */
  subscribe(fn: (key: string, running: boolean) => void): () => void;
};
/** A pane body showing the registry's terminal `key`. */
export function TerminalView(props: { termKey: string }): JSX.Element;
```

- **Keys:** `terminal:<uuid>`, `command:<commandId>`, `cli:<sessionId>`.
- The xterm instance is created at `start` in an off-screen host element. `attach` moves it into the pane and runs the fit addon; resizing a pane resizes the PTY.

- [ ] **Step 1: Write the failing tests** (mock `@xterm/xterm`, `@xterm/addon-fit` and the PTY API):

```ts
test("detach_and_attach_keep_the_pty"); // start, attach(el1), detach, attach(el2) → opener called once, ptyKill never
test("start twice opens one PTY");
test("exit marks the key stopped and notifies"); // channel sends {kind:"exit"} → isRunning false, subscriber got (key,false)
test("kill stops the PTY and forgets the key"); // ptyKill(id) called; start again opens a new PTY
```

- [ ] **Step 2: Run them.** Expected: FAIL (the module is missing).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the gate. Expected: green.
- [ ] **Step 5: Commit** `feat(terminals): registry that keeps terminals alive across panes`

---

### Task 3: Store: layouts, panes, terminals, commands, CLI view

**Files:**

- Modify: `src/stores/app.ts`, `src/stores/app.test.ts`
- Create: `src/stores/layout.ts`, `src/stores/layout.test.ts` (pure layout helpers)

**Interfaces:**

- **Consumes:** the Task 1 wrappers and the Task 2 `terminals`.
- **Produces:**

```ts
// layout.ts
export type PaneContent =
  | { kind: "session"; id: string; view: "chat" | "cli" }
  | { kind: "draft"; projectId: string }
  | { kind: "terminal"; id: string }
  | { kind: "command"; id: string }
  | null;
export type LayoutKind = "single" | "two" | "grid";
export type ProjectLayout = { kind: LayoutKind; panes: PaneContent[]; focus: number };
export const PANE_COUNT: Record<LayoutKind, number> = { single: 1, two: 2, grid: 4 };
/** Puts `content` in pane `index`; if the same session/terminal/command is in another pane, that pane empties. */
export function place(l: ProjectLayout, index: number, content: PaneContent): ProjectLayout;
/** Changes the layout kind, keeping panes in order; extra panes drop off, missing ones are null; focus is clamped. */
export function resize(l: ProjectLayout, kind: LayoutKind): ProjectLayout;
/** Parses a stored layout; unknown, broken or stale entries (ids not in `known`) become null. Never throws. */
export function parseLayout(
  raw: Layout | null,
  known: { sessions: Set<string>; commands: Set<string> },
): ProjectLayout;
/** What is saved: CLI views are saved as chat and terminals as null (neither survives a restart). */
export function toStored(l: ProjectLayout): { kind: LayoutKind; panes: PaneContent[] };
```

- **Store changes:**
  - `selected` is replaced by `activeProject: string | null`, `layouts: Record<projectId, ProjectLayout>`, `terminalsByProject: Record<projectId, { id: string }[]>`, `commands: Record<projectId, SavedCommand[]>` and `running: Record<termKey, boolean>` (fed by `terminals.subscribe`).
  - `open(content)` places content in the active layout's focused pane. When the content belongs to another project, that project becomes active first.
  - `focusPane(i)`, `setLayoutKind(kind)`, `placeInPane(i, content)`, `clearPane(i)`.
  - Terminals: `openTerminal(projectId)` (new id, `terminals.start` with `ptyOpenShell(projectId)`, then `open`) and `closeTerminal(id)`.
  - Commands: `addCommand(projectId, command)`, `removeCommand(id)` (also kills it), `runCommand(id)` (start if not running, then open), `stopCommand(id)`.
  - CLI view:
    - `openCli(sessionId)`: `terminals.start("cli:"+id, sessionsOpenCli…)`, then the pane's view becomes `"cli"`.
    - `closeCli(sessionId)`: kill the terminal, `sessionsCloseCli`, view becomes `"chat"`.
    - When `cli:` stops on its own, the store sets the view to chat and refreshes sessions.
  - `send`, `answer`, `stop` and `setOptions` take the session id: `send(target: { sessionId } | { draftProjectId }, text)` etc. The draft's options stay in `draft`.
  - `layouts_save` runs after every layout change (no debounce needed: it is one small row).
  - At load: `layouts_get` and `commands_list` for each project.

- [ ] **Step 1: Write the failing tests:**

```ts
// layout.test.ts
test("placing_moves_instead_of_duplicating");
test("resize keeps panes in order and clamps focus");
test("stale_layout_entries_become_empty_panes"); // unknown session id, deleted command, kind "weird", panes not an array, raw null
test("toStored saves cli as chat and drops terminals");
// app.test.ts (existing tests move to the new send/answer signatures)
test("opening a session from another project switches the active project");
test("cli_exit_returns_pane_to_chat"); // subscriber reports ("cli:s1", false) → view "chat", sessionsList refreshed
test("runCommand starts once and opens the pane");
test("every layout change is saved");
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Move the existing 1b store tests to the new signatures. Their assertions do not change.
- [ ] **Step 4: Run** the gate. Expected: green.
- [ ] **Step 5: Commit** `feat(app): per-project pane layouts, terminals, commands and CLI view in the store`

---

### Task 4: Panes and the split grid

**Files:**

- Create: `src/features/panes/{PaneGrid,Pane,PaneHeader,PaneFooter,LayoutSwitch,UsageMeter}.tsx`, tests `Pane.test.tsx`, `PaneGrid.test.tsx`
- Modify: `src/features/chat/ChatView.tsx` (takes `content` and a `compact` flag instead of reading `selected`), `ChatHeader.tsx` (the Chat/CLI switch becomes live), `src/features/shell/{Shell,Titlebar}.tsx`, `src/App.tsx`, i18n files

**Interfaces:**

- **Consumes:** the Task 3 store; `TerminalView` (Task 2).
- **Behavior:**
  - **`PaneGrid`** draws the active project's layout:
    - `single`: one pane with no pane header or footer, the full `ChatHeader` (as in 1b).
    - `two`: two columns.
    - `grid`: 2×2.
    - Panes are separated by 1px `--line` gaps.
  - **`Pane`** shows by content:
    - a session in chat: `ChatView compact`;
    - a session in CLI: `TerminalView termKey="cli:<id>"`;
    - a terminal or a command: `TerminalView`;
    - a draft: the draft chat;
    - null: a dashed drop target with `panes.dropHere`.
    - Clicking a pane focuses it.
  - **`PaneHeader`:** grip (the drag source for moving the pane), badge or run dot, title, ✕ (`clearPane`; it does not stop terminals or commands).
  - **`PaneFooter`:**
    - the mini Chat/CLI switch (sessions only);
    - the branch (`session.branch`, else nothing);
    - the account name;
    - `UsageMeter`: five-hour %, time to `five_hour_resets_at` as `3h 12m` (`panes.resetsIn`), and a 46×4 bar.
    - Terminals show `panes.terminal`; commands show the command line.
  - **`LayoutSwitch` `1 · 2 · 2×2`:** in the macOS title strip on the right. On Windows and Linux there is no strip, so it sits at the right of a 32px bar above the grid.
  - **Drag and drop:** sidebar rows and pane grips are `draggable` with `application/x-nexum-pane` JSON of a `PaneContent`. Dropping on a pane calls `placeInPane`. ⌘1–9 and clicks still open into the focused pane.
  - **The Chat/CLI switch** (single header and pane footer) calls `openCli` / `closeCli`. It is disabled while a chat turn is running (`session.status === "running"`), with the tooltip `panes.stopFirst`.

- [ ] **Step 1: Write the failing tests:**

```tsx
test("grid layout renders four panes and marks the focused one"); // ring class on focus index
test("dropping a session on a pane places it"); // fireEvent.drop with dataTransfer JSON → placeInPane(i, content)
test("pane footer shows usage and time to reset"); // 31, resets in 3h12m → "31% · 3h 12m"
test("cli switch is disabled while a turn runs");
test("single layout shows the full chat header and no pane header");
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the gate. Then take a screenshot of a 2×2 grid in the browser pane with a fake backend (as in 1b): two Claude sessions (one in chat), a terminal and a command, compared with the mockup's split view.
- [ ] **Step 5: Commit** `feat(panes): split grid with 1, 2 and 2×2 layouts`

---

### Task 5: Sidebar terminals and commands

**Files:**

- Modify: `src/features/sidebar/{Sidebar,ProjectGroup}.tsx`
- Create: `src/features/sidebar/{TermRow,AddCommandDialog}.tsx`, test `TermRow.test.tsx`
- Modify: i18n files

**Interfaces:**

- **Consumes:** the Task 3 store (`commands`, `terminalsByProject`, `running`, `runCommand`, `stopCommand`, `removeCommand`, `openTerminal`, `closeTerminal`).
- **Behavior:**
  - **Under each project's sessions:** a "Terminals and commands" label (`sidebar.terminals`), then:
    - one `TermRow` per saved command: green ● when running, faint ○ when stopped, the command line in mono. Click runs or opens it. The menu has Run / Stop / Remove.
    - one row per open terminal, titled `sidebar.terminalN`.
    - "+ Terminal" and "+ Command". The latter opens `AddCommandDialog` with one input, required and trimmed.
  - **Shortcuts:** ⌘1–9 continue across sessions, then terminals and commands, in the order shown (the mockup gives ⌘7/⌘8 to commands).
  - **Dragging:** rows are draggable into panes (Task 4).

- [ ] **Step 1: Write the failing tests:**

```tsx
test("command row shows a green dot while running and a faint one when stopped");
test("clicking a stopped command runs it");
test("add command dialog trims and rejects empty input");
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the gate. Take a screenshot of the sidebar with commands and compare it with the mockup.
- [ ] **Step 5: Commit** `feat(sidebar): terminals and saved commands`

---

### Task 6: Finish

- [ ] **Step 1:** Update `docs/DESIGN.md` §9 status (1c built; the CLI-turns divider and saved commands as decided). Check that both i18n files have the same keys (existing test).
- [ ] **Step 2: Full gate** three times; CI green on macOS, Windows and Linux.
- [ ] **Step 3: Commit** `docs: phase 1c CLI view, terminals and split grid`
