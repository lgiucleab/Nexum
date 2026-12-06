# Phase 1b: Window Shell and Chat Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the debug screen with the real Nexum window from the approved mockup: account rail, project and session sidebar, and a chat view that streams replies, shows tools, diffs and permission cards, reports cost, time and limits after each turn, and resumes history after a restart.

**Architecture:**

- **Backend:** a small extension for what the composer needs:
  - per-session effort and permission mode, passed to the CLI as flags;
  - turn duration and context use in `TurnEnd`;
  - a `usage_latest` command;
  - the native folder picker.
- **Frontend:**
  - One pure reducer turns a session's events into transcript items. Live events and stored history go through the same reducer, so a reopened chat looks exactly like the live one.
  - A Zustand store holds accounts, projects, sessions and each session's events. Components only read the store and call its actions.
  - Plan 1c replaces the "CLI" half of the Chat/CLI switch and adds the split grid; plan 1d adds the right panel and worktrees.

**Tech Stack:**

- Already in use: Tauri 2 commands and channels, React 19 + TypeScript, Tailwind v4, react-i18next.
- New:
  - Zustand.
  - shadcn/ui for dialog, dropdown menu and tooltip (built on Radix).
  - react-markdown + remark-gfm.
  - @fontsource for Inter and JetBrains Mono.
  - tauri-plugin-dialog.
  - Vitest with jsdom and @testing-library/react.

**Spec:** `docs/DESIGN.md` (§6 Look, Accent and account color, Chat and CLI views, Cost per turn, CLI stderr; §9 phase 1). Approved mockup: `.superpowers/mockups/phase1.html`, "Main window" view (git-ignored; owner's reference screenshots in `.superpowers/design-refs/`, never committed).

## Global Constraints

- **Rules 1–6 of CLAUDE.md:**
  - Every visible string comes from `src/i18n/en.json` and `es.json`, including tooltips, `aria-label`s and placeholders. ESLint `react/jsx-no-literals` enforces this.
  - Nothing reads CLI credentials.
  - No automatic account switching.
- **Look:**
  - Tokens are copied verbatim from the mockup's `:root`: `--bg #0b0b0c`, `--panel #121214`, `--panel2 #18181b`, `--line #232326`, `--line2 #2e2e33`, `--text #e6e6e8`, `--dim #9a9aa2`, `--faint #64646c`, `--amber #f2a93b`, `--amber-bg rgba(242,169,59,.12)`, `--green #4ade80`, `--red #f87171`, `--bubble #14201f`.
  - Type: Inter 13px/1.45 body; JetBrains Mono for code, tools, branches and costs.
  - Sizes: rail 56px, sidebar 268px, chat header 46px, titlebar 40px.
- **Colors:** amber is the only accent (primary buttons, active toggles, "needs you"). The account color is used only for the rail ring, the session dot and the CLI badge.
- **Account colors to choose from:** `#d97757`, `#a78bfa`, `#6b8afd`, `#4ade80`, `#f472b6`, `#facc15`.
- **No network fonts or CDNs.** Fonts are bundled and the CSP stays as it is.
- **Gemini, Codex and OpenCode are not added here.** The rail and badges take `ClientKind` so they render once those adapters exist.
- **Code style:** a header comment in every file, TSDoc and `///` on every item, English only. Commits are Conventional Commits ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Gate before each commit:**
  - `bun run lint`, `bunx tsc --noEmit`, `bun run test`.
  - For backend changes, also `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`.
  - Each visible task ends with `bun run tauri dev` and a screenshot compared against the mockup.

## Review Focus

1. **Events for a session the user is not looking at.** They land in that session's own transcript. Its sidebar row shows "Wants to use <tool>" in amber when a permission is pending. Switching to it shows everything. (Task 4 test `events_for_background_session_stay_separate`.)
2. **Reopening after a restart.** Stored history renders the same items as the live stream did: text arrives as flushed chunks, not single deltas. A permission request that was never answered before the CLI exited shows as expired, not as clickable buttons. (Task 3 tests `history_matches_live_stream`, `unanswered_permission_expires_after_exit`.)
3. **Sending while a turn is still running.** The composer stays enabled, the message appears at once, and both replies land in order. The backend already counts turns. (Task 4 test `send_during_running_turn_appends_in_order`.)
4. **Odd event content:**
   - tool input that is not an object;
   - an empty `text_delta`;
   - `unknown` events;
   - a `tool_result` with no matching call;
   - a `turn_end` with every optional field null.
     None of these may throw or render "undefined". (Task 3 test `odd_events_do_not_break_transcript`.)
5. **Backend errors on user actions:** removing an account that has sessions (`account.in_use`), a missing CLI (`cli.missing`), or a send that fails. The user sees the translated message in the error bar, and the store stays consistent. (Task 4 test `failed_send_shows_error_and_keeps_draft`.)

---

### Task 1: Backend support for the composer and the shell

**Files:**

- Modify: `src-tauri/src/storage/migrations.rs` (migration 2)
- Modify: `src-tauri/src/sessions/mod.rs`, `sessions/service.rs`
- Modify: `src-tauri/src/adapters/mod.rs`, `adapters/claude.rs`
- Modify: `src-tauri/src/events.rs`, `commands.rs`, `lib.rs`
- Modify: `src-tauri/Cargo.toml`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`
- Modify: `src/lib/api.ts`, `src/lib/api.test.ts`
- Test: in-file tests, `tests/session_service.rs`, the `claude.rs` fixture tests

**Interfaces:**

- **Produces (Rust):**
  - **Migration 2:** `ALTER TABLE sessions ADD COLUMN effort TEXT; ALTER TABLE sessions ADD COLUMN permission_mode TEXT;` (NULL = the CLI's default).
  - **`Session` and `NewSession`:** gain `effort: Option<String>` and `permission_mode: Option<String>` (camelCase over IPC).
  - **`pub fn sessions::set_options(db, id, model: Option<String>, effort: Option<String>, permission_mode: Option<String>) -> Result<(), StorageError>`**
  - **`SessionService::set_options(id, model, effort, permission_mode) -> Result<(), ServiceError>`:** if a process is live, it is stopped first (`stop_live`), so the next send respawns with the new flags and `--resume`.
  - **`SpawnOptions.effort: Option<String>`:** `build_args` adds `--effort <v>`. `spawn()` passes the session's `effort` and `permission_mode`.
  - **`AgentEvent::TurnEnd` gains three fields, each with `#[serde(default)]` so stored rows from 1a still parse:**
    - `duration_ms: Option<u64>`, from the result's `duration_ms`;
    - `context_tokens: Option<u64>` = `input_tokens + cache_creation_input_tokens + cache_read_input_tokens + output_tokens` of the result's `usage`;
    - `context_window: Option<u64>` = the largest `contextWindow` in `modelUsage`.
  - **Commands:**
    - `sessions_set_options(id, model, effort, permissionMode)`;
    - `usage_latest(accountId) -> Option<UsageSnapshot>`;
    - `projects_pick_folder() -> Option<PathBuf>` (the folder picker from tauri-plugin-dialog, run in Rust, so the webview gets no file-system permission);
    - `sessions_create` takes the new `NewSession` fields.
  - **Window:** `"titleBarStyle": "Overlay", "hiddenTitle": true` in `tauri.conf.json` (macOS-only keys; Windows and Linux keep native decorations). Capability `core:window:allow-start-dragging`.
- **Produces (TS, `src/lib/api.ts`):**
  - matching types (`UsageSnapshot { ts, status, usage, costUsd }`, `Session.effort`, `Session.permissionMode`, `NewSession.effort`, `NewSession.permissionMode`, and the `turn_end` fields `duration_ms`, `context_tokens`, `context_window`);
  - the wrappers `sessionsSetOptions`, `usageLatest` and `projectsPickFolder`.

- [ ] **Step 1: Write the failing tests**

```rust
// adapters/claude.rs: on the multi_turn fixture's first result line
#[test] fn turn_end_carries_duration_and_context()   // duration_ms == Some(2313), context_tokens == Some(2+38478+0+3), context_window == Some(1_000_000)
#[test] fn turn_end_from_1a_row_still_parses()       // serde_json::from_str(r#"{"type":"turn_end","cost_usd":null,"is_error":false}"#) is Ok, new fields None
#[test] fn build_args_includes_effort_and_mode()     // effort Some("high"), permission_mode Some("plan") → "--effort","high","--permission-mode","plan" adjacent pairs
// sessions/mod.rs
#[test] fn set_options_round_trips()                 // create, set_options(Some("opus"),Some("high"),Some("acceptEdits")), get → same values; migration 2 on a v1 db keeps rows
```

```rust
// tests/session_service.rs
#[tokio::test] async fn set_options_restarts_with_new_flags()
// send (argv log line 1 has no --effort); set_options(effort "low"); send again
// → argv log line 2 contains "--effort","low" and "--resume"
```

- [ ] **Step 2: Run them, and check that they fail for the right reason** (missing fields or functions).

Run: `cd src-tauri && cargo test turn_end_ build_args_includes_effort set_options`
Expected: compile errors naming `duration_ms`, `effort` and `set_options`.

- [ ] **Step 3: Implement** the items in Interfaces. Add `tauri-plugin-dialog` (latest 2.x) and register it in `lib.rs`. Add an `api.test.ts` case: `usageLatest` passes `{ accountId }`.

- [ ] **Step 4: Run the full backend and frontend gates.** Expected: all green.

- [ ] **Step 5: Commit** `feat(sessions): effort, permission mode, turn timing and context use`

---

### Task 2: Frontend foundations (theme, fonts, components, store skeleton, test setup)

**Files:**

- Modify: `package.json`, `vite.config.ts`, `src/index.css`, `src/main.tsx`
- Create: `src/components/ui/{dialog,dropdown-menu,tooltip}.tsx` (shadcn CLI output, then edited)
- Create: `src/lib/cn.ts`, `src/test/setup.ts`
- Modify: `src/i18n/en.json`, `es.json`

**Interfaces:**

- **Produces:**
  - Tailwind v4 `@theme` colors named after the mockup tokens (`bg-panel`, `border-line2`, `text-dim`, `text-amber`, `bg-amber-bg`, `bg-bubble`…), plus `font-mono` = JetBrains Mono and `font-sans` = Inter.
  - `cn(...classes)`: `clsx` + `tailwind-merge`, as shadcn expects.
  - The `Dialog`, `DropdownMenu` and `Tooltip` primitives in Nexum colors. The shadcn "Close" screen-reader label goes through `t("common.close")`.
  - Vitest runs `*.test.tsx` in jsdom (`environmentMatchGlobs` or per-file `// @vitest-environment jsdom`), with `src/test/setup.ts` loading `@testing-library/jest-dom` and i18n in English.

- [ ] **Step 1: Write the failing test** `src/components/ui/dialog.test.tsx`:

```tsx
test("dialog close button has a translated label", () => {
  render(
    <Dialog open>
      <DialogContent>
        <DialogTitle>x</DialogTitle>
      </DialogContent>
    </Dialog>,
  );
  expect(screen.getByRole("button", { name: en.common.close })).toBeInTheDocument();
});
```

- [ ] **Step 2: Run** `bun run test`. Expected: FAIL (the module is missing).
- [ ] **Step 3: Install and add:**
  - `zustand`, `react-markdown`, `remark-gfm`, `@fontsource/inter`, `@fontsource/jetbrains-mono`, `clsx`, `tailwind-merge` (no JS dialog package: the folder picker runs in Rust);
  - dev: `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `@testing-library/user-event`;
  - the shadcn components (`bunx shadcn@latest add dialog dropdown-menu tooltip`), then edit each: a header comment, TSDoc, Nexum tokens, i18n labels.
- [ ] **Step 4: Run** `bun run test`, `bun run lint`, `bunx tsc --noEmit`. Expected: green.
- [ ] **Step 5: Commit** `feat(ui): theme tokens, fonts and base components`

---

### Task 3: Transcript reducer

**Files:**

- Create: `src/features/chat/transcript.ts`, `src/features/chat/transcript.test.ts`

**Interfaces:**

- **Consumes:** `AgentEvent`, `StoredMessage`, `PermissionDecision` from `src/lib/api.ts`.
- **Produces:**

```ts
/** An event with the time Nexum got it (stored createdAt, or Date.now() when live). */
export type TimedEvent = { event: AgentEvent; at: number };
export type ToolEntry = {
  id: string;
  name: string;
  summary: string;
  input: unknown;
  output: string | null;
  isError: boolean;
};
export type Item =
  | { kind: "user"; key: string; text: string }
  | { kind: "text"; key: string; text: string } // consecutive text_delta merged
  | { kind: "tools"; key: string; tools: ToolEntry[]; at: number } // consecutive tool_call/tool_result grouped
  | { kind: "diff"; key: string; path: string; unified: string }
  | {
      kind: "permission";
      key: string;
      id: string;
      tool: string;
      input: unknown;
      state: "open" | "allowed" | "always" | "denied" | "expired";
      automatic: boolean;
      at: number;
    }
  | {
      kind: "turn";
      key: string;
      costUsd: number | null;
      durationMs: number | null;
      fiveHourPct: number | null;
      isError: boolean;
    }
  | { kind: "notice"; key: string; tone: "warning" | "error"; text: string } // error events; text is the CLI's own
  | { kind: "resumed"; key: string; model: string | null }; // session_started after an exited
export function buildTranscript(events: TimedEvent[]): Item[];
export function fromStored(messages: StoredMessage[]): TimedEvent[];
/** For the sidebar row: a pending permission's tool, else the first line of the last text (≤80 chars), else null. */
export function sessionLine(
  items: Item[],
): { kind: "needs"; tool: string } | { kind: "text"; text: string } | null;
/** Context use for the composer: the last turn_end's context_tokens / context_window as 0..1, or null. */
export function contextUse(events: TimedEvent[]): number | null;
```

- **Rules the tests pin:**
  - `summary` is `input.file_path` / `notebook_path` / `path`, shown as the file name only; `input.command` for Bash; otherwise "".
  - A `diff` event ends the current `tools` group and `text` item.
  - `turn.fiveHourPct` is the latest `usage.five_hour_pct` seen before that `turn_end`. Keys are stable (the event index of the item's first event), so React keeps rows mounted while streaming.

- [ ] **Step 1: Write the failing tests:**

```ts
test("text deltas merge into one text item");
test("tool calls group until text arrives, results fill their call"); // Read a.rs, Read b.rs → one tools item, 2 entries, outputs set
test("permission states follow answers"); // open → allowed / always / denied; automatic flag kept
test("unanswered_permission_expires_after_exit"); // permission_request, exited → state "expired"
test("history_matches_live_stream"); // live: deltas "Hel","lo"; stored: one text_delta "Hello" → equal Items ignoring keys
test("turn item carries cost, duration and last five-hour pct");
test("resumed divider appears only after an exit");
test("odd_events_do_not_break_transcript"); // non-object input, empty delta, unknown, orphan tool_result, all-null turn_end
test("sessionLine prefers a pending permission");
test("contextUse reads the last turn_end"); // 220000/1000000 → 0.22; no window → null
```

- [ ] **Step 2: Run** `bun run test transcript`. Expected: FAIL (the module is missing).
- [ ] **Step 3: Implement** the reducer as one pass over the events.
- [ ] **Step 4: Run** `bun run test`. Expected: green.
- [ ] **Step 5: Commit** `feat(chat): transcript reducer shared by live and stored events`

---

### Task 4: App store

**Files:**

- Create: `src/stores/app.ts`, `src/stores/app.test.ts`

**Interfaces:**

- **Consumes:**
  - every wrapper in `src/lib/api.ts`, including Task 1's;
  - `TimedEvent` and `fromStored` (Task 3).
- **Produces** `useApp` (Zustand) with:

```ts
type State = {
  ready: "loading" | "ok" | ApiError; // app_status result
  accounts: Account[];
  status: Record<string, AccountStatus | "unknown">;
  usage: Record<string, UsageSnapshot | null>;
  projects: Project[];
  sessions: Record<string, Session[]>; // by projectId
  events: Record<string, TimedEvent[]>; // by sessionId
  selected: { kind: "session"; id: string } | { kind: "draft"; projectId: string } | null;
  draft: {
    accountId: string | null;
    model: string | null;
    effort: string | null;
    permissionMode: string | null;
  };
  error: ApiError | null;
};
type Actions = {
  load(): Promise<void>; // app_status, then accounts, statuses, usage, projects, sessions
  select(sel: State["selected"]): Promise<void>; // a session's history is loaded once (sessionsMessages → fromStored)
  send(text: string): Promise<void>; // draft: sessionsCreate (title = first line, ≤60 chars) then send
  answer(requestId: string, decision: PermissionDecision): Promise<void>;
  stop(): Promise<void>;
  setOptions(p: Partial<State["draft"]>): Promise<void>; // draft: local; session: sessionsSetOptions
  addProject(): Promise<void>; // projectsPickFolder → projectsAdd; null = cancelled, no-op
  addAccount(name: string, color: string, useDefaultLogin: boolean): Promise<Account>;
  updateAccount(id: string, name: string, color: string): Promise<void>;
  removeAccount(id: string): Promise<void>;
  refreshAccount(id: string): Promise<void>; // status + usage
  dismissError(): void;
};
```

- **Rules the tests pin:**
  - `send` creates one `Channel<AgentEvent>` per send. Its `onmessage` appends `{ event, at: Date.now() }` to `events[thatSessionId]`, never to the selected session.
  - On `turn_end` and `exited`: `sessionsList(projectId)` refreshes that project's sessions, and `refreshAccount(accountId)` runs.
  - The user's message is shown by the backend's own `user_message` event (no optimistic copy), so it is never doubled.
  - Every rejected call sets `error` and leaves the rest of the state as it was.

- [ ] **Step 1: Write the failing tests.** Mock `src/lib/api` with `vi.mock`, and replace `Channel` with a class that stores `onmessage`:

```ts
test("load fills accounts, projects and sessions");
test("events_for_background_session_stay_separate"); // send in A, select B, A's channel emits → events[A] grows, events[B] unchanged
test("send from a draft creates the session titled by the first line");
test("send_during_running_turn_appends_in_order");
test("failed_send_shows_error_and_keeps_draft"); // sessionsSend rejects {code:"cli.missing"} → error.code, selected unchanged
test("turn_end refreshes sessions and account usage");
test("history is loaded once per session");
test("addProject does nothing when the picker is cancelled");
```

- [ ] **Step 2: Run** `bun run test app`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/stores/app.ts`.
- [ ] **Step 4: Run** `bun run test`. Expected: green.
- [ ] **Step 5: Commit** `feat(app): store for accounts, projects, sessions and live events`

---

### Task 5: Window shell: titlebar, rail, sidebar, error bar

**Files:**

- Create: `src/features/shell/{Shell,Titlebar,ErrorBar,StartupError}.tsx`
- Create: `src/features/accounts/{Rail,AccountRing,AddAccountDialog,SignInDialog}.tsx`
- Create: `src/features/sidebar/{Sidebar,ProjectGroup,SessionRow}.tsx`
- Create: `src/components/{ClientBadge,Kbd,Terminal}.tsx`
- Move: `src/features/debug/TerminalPane.tsx` → `src/components/Terminal.tsx`
- Delete: `src/features/debug/`
- Modify: `src/App.tsx`, i18n files
- Test: `src/features/sidebar/SessionRow.test.tsx`, `src/features/accounts/AccountRing.test.tsx`

**Interfaces:**

- **Consumes:** `useApp` (Task 4); `sessionLine` (Task 3); the Task 2 primitives.
- **Produces:**
  - **`<Shell/>`:** titlebar + rail + sidebar + `<ChatView/>` slot (Task 6).
  - **`<StartupError code/>`:** shown when `ready` is an `ApiError`.
  - **`<ClientBadge client color size/>`:** a letter badge (C/X/G/O) in the account color, as in the mockup.
  - **`<Terminal open={(cols, rows, channel) => Promise<string>} onExit?/>`:** the old `TerminalPane`, unchanged in behavior.
- **Behavior (from the mockup and DESIGN §9):**
  - **Titlebar:** 40px, `data-tauri-drag-region`, "Nexum". On macOS it leaves 76px on the left for the traffic lights. Elsewhere it is a plain strip under the native title bar.
  - **Rail:**
    - The logo.
    - One `AccountRing` per account, coloured with `conic-gradient(color pct%, var(--line2) 0)`. The fill is `usage.usage.five_hour_pct ?? 0`. The status dot is green when signed in, amber when signed out, and faint when unknown.
    - Each ring has a tooltip: name · client · pct.
    - Clicking a ring opens a menu: Sign in, Check status, Edit (the same dialog, prefilled, calling `accountsUpdate`), Remove.
    - `+` opens `AddAccountDialog`: name, colour swatches from Global Constraints, and "Use the login I already have" (shown only while no default account exists for that client). After adding, `SignInDialog` opens with `<Terminal open={…accountsLogin}/>`; closing it calls `refreshAccount`.
    - The settings button opens a menu with the language (English / Español) through `i18n.changeLanguage`, saved in `localStorage`.
  - **Sidebar:**
    - Search filters session titles. ⌘K (Ctrl+K off macOS) focuses it.
    - A collapsible group per project: its name, "+ New session" (selects a draft), and session rows.
    - `SessionRow`: badge, title, account dot, then `sessionLine` (amber "● Wants to use <tool>", or dim text), and `<Kbd>⌘n</Kbd>` for the first nine visible rows. ⌘1–9 / Ctrl+1–9 selects them.
    - "+ Add project" in the footer.
    - Diff counts and "Terminals and commands" are not shown (plans 1d and 1c).
  - **ErrorBar:** a dismissible strip above the chat with `t(\`errors.${code}\`)`. Unknown codes fall back to `errors.unknown`.

- [ ] **Step 1: Write the failing tests:**

```tsx
test("session row shows amber line when a permission is pending"); // getByText(en.sidebar.wantsToUse with tool "Edit") has class text-amber
test("session row shows the shortcut for the first nine rows only");
test("account ring fill follows five-hour usage"); // style background contains "31%"
test("account ring shows amber dot when signed out");
```

- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.** Make the debug screen's useful pieces into the components above, then delete `src/features/debug/`.
- [ ] **Step 4: Run** the gate. Then `bun run tauri dev` with the existing data: add a project and check the rail rings, then take a screenshot and compare it with the mockup's rail and sidebar.
- [ ] **Step 5: Commit** `feat(shell): titlebar, account rail and session sidebar`

---

### Task 6: Chat view and composer

**Files:**

- Create: `src/features/chat/{ChatView,ChatHeader,Transcript,Markdown,ToolRow,DiffBlock,PermissionCard,TurnFooter,Composer,OptionPill}.tsx`
- Modify: `src/features/shell/Shell.tsx`, i18n files
- Test: `src/features/chat/PermissionCard.test.tsx`, `Composer.test.tsx`, `Transcript.test.tsx`

**Interfaces:**

- **Consumes:** `useApp`; `buildTranscript`, `contextUse` (Task 3); `ClientBadge`; the primitives.
- **Behavior (from the mockup):**
  - **Header:** badge, title, account chip, a branch chip when `session.branch` is set, and the Chat/CLI switch. CLI is disabled, with the tooltip `chat.cliLater` (plan 1c turns it on). The split and right-panel buttons come in 1c and 1d.
  - **Transcript:**
    - `user` → the right-aligned panel2 bubble.
    - `text` → the `--bubble` bubble, rendered by `<Markdown>`: react-markdown + remark-gfm. Fenced code uses the mockup's `.code` style, with a file-name or language bar and a copy button. Links render as plain text with the URL in a tooltip. Opening them in the browser needs the opener plugin, which this plan does not add.
    - `tools` → one dim row: "✓ Read `a.rs`, `b.rs` · 3 tools" plus the time, which expands to show each tool's input and output (output limited to 40 lines with "Show all"). A tool with `isError` shows a red ✕.
    - `diff` → the `.code` block, with `+` lines green and `-` lines red, the file name and "+n −m" in the bar.
    - `permission`:
      - `open`: an amber card. Its title is `t("chat.permission.title", { tool })` with the Bash command or the file path in mono, and its buttons are Allow (amber) / Always allow in this project / Deny.
      - `allowed`, `always` and `denied`: a dim "✓ You allowed `Tool · summary`" row ("Allowed automatically" when `automatic`).
      - `expired`: a dim "Expired: the CLI stopped before an answer" row.
    - `turn` → faint mono "$0.04 · 18 s · 5-hour limit 31%". Missing parts are left out. An error turn shows `chat.turnFailed`.
    - `notice` → an amber (warning) or red (error) line with the CLI's text.
    - `resumed` → the divider "✳ Resumed session · <model>".
    - It sticks to the bottom while streaming, unless the user has scrolled up.
  - **Composer:**
    - A textarea, "Message Claude…" (`t("chat.placeholder", { client })`). Enter sends, Shift+Enter adds a new line. It stays enabled while running. Send is the amber ↑, or ■ Stop while `status === "running"`.
    - Pills: account (drafts only, required before sending), model (Default / Opus / Sonnet / Haiku → `null`, `opus`, `sonnet`, `haiku`), effort (Default / low / medium / high / xhigh / max), permission mode (Ask before edits → `null`, Accept edits → `acceptEdits`, Plan only → `plan`).
    - Changing a pill on a running session asks for confirmation first ("This stops the current reply"). On an idle session it applies at once.
    - The right side shows `t("chat.context", { pct })` from `contextUse`, hidden when null.
  - **Empty states:**
    - No projects: "Add a project to start" with the button.
    - A project with no session selected: "Pick a session or start a new one".

- [ ] **Step 1: Write the failing tests:**

```tsx
test("permission card buttons answer with the right decision"); // click "Always allow in this project" → answer(id, "always_allow")
test("expired permission shows no buttons");
test("composer sends on Enter and keeps Shift+Enter as newline");
test("composer shows Stop while the session is running");
test("draft cannot send until an account is chosen");
test("transcript renders a turn footer without missing parts"); // costUsd null, durationMs 18000, pct 31 → "18 s · 5-hour limit 31%"
```

- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the gate. Then, in `bun run tauri dev` with a signed-in account:
  1. Start a session and ask for something that reads a file and runs a command.
  2. Allow once, then use "always allow".
  3. Check the turn footer and the context %.
  4. Quit and reopen: the history is the same, and sending resumes it.
  5. Take screenshots of the chat and compare them with the mockup.
- [ ] **Step 5: Commit** `feat(chat): chat view, permission cards and composer`

---

### Task 7: Finish

**Files:**

- Modify: `docs/DESIGN.md` (§9: mark 1b items built; record the rulings that change spec wording, if any), `README.md` / `README.es.md` (only if they describe the debug screen)

- [ ] **Step 1:** `grep -rn "debug" src` finds nothing left from the bench. Every `t("…")` key exists in both language files: the existing test `i18n.test.ts` checks that the key sets match.
- [ ] **Step 2: Full gate** (all commands in Global Constraints) three times in a row; CI green on macOS, Windows and Linux.
- [ ] **Step 3: Commit** `docs: phase 1b window shell and chat`
