# Visual Refresh ("Blend") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the violet look with the approved Blend palette and t3code-style layout, delete the built-in code editor, and add "Open in {editor}" on a project's right-click menu.

**Architecture:** Most colour comes from the shadcn tokens in `src/index.css`, so the palette is a value change plus a new `attention` token family that takes over "needs you / running / focus" from `primary`. Layout changes are local to the sidebar, chat header, transcript, composer and permission card, plus one new Git card. Editor detection is a small Rust module beside the CLI discovery.

**Tech Stack:** Tauri 2 (Rust), React 19 + TypeScript, Tailwind 4 tokens, shadcn/ui (Radix), Zustand, react-i18next, Vitest, cargo test, bun.

**Spec:** `docs/superpowers/specs/2026-12-12-visual-refresh-design.md` (approved mockup `.superpowers/brainstorm/47980-1797098964/content/final-review-v4.html`, `approval-card-v4.html`; not committed).

**Branch:** create `visual-refresh` from `first-launch-signin` (it holds the design and the sign-in screen this plan restyles).

## Global Constraints

- CLAUDE.md rules 1–6 hold. Rule 2: the editor detection only checks for app bundles and executables on PATH; it never reads any CLI or editor config or credential file.
- Every new user-visible string goes into both `src/i18n/en.json` and `src/i18n/es.json` (ESLint enforces it). Spanish strings are in Spanish.
- A header comment in every new file; doc comments on every function, struct, component and hook; English only.
- macOS, Windows and Linux: paths through `std::path`; processes started with an argument list, never a shell string; shortcut label "⌘↵" on macOS and "Ctrl+Enter" elsewhere (use `isMac()` from `src/lib`).
- Fonts: Inter (`--font-sans`) and JetBrains Mono (`--font-mono`) only. No serif anywhere.
- Token values are exactly the spec's table (dark / light):
  background `#141413` / `#fbfaf7`; card `#1c1c1b` / `#ffffff`; panel (sidebar, composer) `#191918` / `#f4f3ee`; foreground `#f2f1ec` / `#1a1a19`; muted-foreground `#a6a49b` / `#66655f`; faint `#706e67` / `#9e9c94`; border `rgba(255,250,235,.07)` / `#e7e5de`; input `rgba(255,250,235,.12)` / `#d9d6cc`; muted (hover) `rgba(255,250,235,.055)` / `#ecebe4`; secondary button `#3a3a38` / `#e7e5de`; attention `#d97757` / `#c6613f`; attention-soft `rgba(217,119,87,.13)` / `rgba(198,97,63,.10)`; attention-text `#e8a088` / `#a64d2f`; green `#7fbf8a` / `#3f8a52`; red `#e07a6e` / `#c2463a`; bubble `#1f1f1d` / `#f1f0ea`.
- `primary` = monochrome (primary = foreground colour, primary-foreground = background colour). `attention` = clay, used only for: an open permission question, running state, focus rings (`--color-ring`).
- Every foreground/background text pair meets WCAG AA: 4.5:1 for body text, 3:1 for large text and UI parts.
- Thresholds: "Done" and "Settled" both use 24 hours (86 400 000 ms).
- Editor detection order and ids: `vscode` "VS Code", `cursor` "Cursor", `zed` "Zed", `windsurf` "Windsurf", `sublime` "Sublime Text", `idea` "IntelliJ IDEA", `webstorm` "WebStorm". macOS app bundles: `Visual Studio Code.app`, `Cursor.app`, `Zed.app`, `Windsurf.app`, `Sublime Text.app`, `IntelliJ IDEA.app` (or `IntelliJ IDEA CE.app`), `WebStorm.app`, in `/Applications` or `~/Applications`. Commands elsewhere: `code`, `cursor`, `zed`, `windsurf`, `subl`, `idea`, `webstorm`.
- The chosen editor is a device preference in localStorage under `nexum.editor` (like `nexum.theme`).
- Approval card: one paragraph, one question, Allow (primary) with a ⌄ menu holding "Always allow in this project", Deny (secondary). No keycaps drawn. ⌘↵/Ctrl+Enter = Allow, Esc = Deny on the newest open card.

## Review Focus

1. **A layout or pane saved with view `ide`** (from before this change) must open as Chat, not crash or show an empty pane. Task 1 adds the test.
2. **No code editor installed.** The menu item must show "No code editor found", disabled, and the Settings section must say so. Opening must never throw an unhandled error, and an editor removed after detection must surface as the app's error bar. Tasks 2–3 add the tests.
3. **Esc and ⌘↵ while typing.** Esc in the composer must not deny a permission while a menu, dialog or the composer's own popup is open, and ⌘↵ in the composer must still send a message when no card is open. Task 11 adds the tests.
4. **A permission with unknown input** (a tool Nexum has never seen, input not an object, or a huge command) must still render a readable, bounded paragraph. Task 11 adds the test.
5. **The light theme** must keep AA contrast for faint text, attention text on attention-soft, and the secondary button. Task 4's token test checks every listed pair in both themes.

---

### Task 1: Delete the built-in code editor

**Files:**

- Delete: `src/features/ide/` (whole folder, its tests included)
- Modify: `src/features/chat/ChatView.tsx` (drop `IdeView` import and the `ide` branch), `src/features/panes/ViewSwitch.tsx`, `src/features/panes/ViewSwitch.test.tsx`, `src/stores/app.ts`, `src/stores/app.test.ts`, `src/stores/layout.ts`, `src/features/sidebar/SidebarToggle.tsx`, `src/lib/api.ts` (drop `readProjectFile`, `writeProjectFile`, `createProjectFile`, `renameProjectFile`, `trashProjectFile`, `ptyOpenSessionShell`; keep `openProjectFile` and `pty_open_shell`)
- Modify: `src-tauri/src/commands.rs` and `src-tauri/src/lib.rs` (drop `read_project_file`, `write_project_file`, `create_project_file`, `rename_project_file`, `trash_project_file` and their tests; keep `open_project_file` and the `project_file` helper it uses)
- Modify: `package.json` (remove `monaco-editor`), `bun.lock`, `vite.config.ts` if it has Monaco worker config, `src/i18n/en.json` + `es.json` (remove the `ide` block and `chat.ide`)
- Modify docs: `CLAUDE.md` line 3, `README.md`, `README.es.md`, `docs/DESIGN.md`: "a chat, an IDE or a terminal" → "a chat or a terminal" (Spanish README: "un chat o una terminal").

**Interfaces:**

- Produces: view type `"chat" | "cli"` everywhere (`stores/layout.ts` `PaneContent`, `stores/app.ts` `showView(sessionId, view: "chat")`).

- [ ] **Step 1: Write the failing tests**

In `src/stores/app.test.ts`, replace the two `showView("s1", "ide")` tests with:

```ts
test("a pane saved with the removed ide view opens as chat", async () => {
  // simulate a layout persisted before the editor was removed
  useLayout.setState(layoutWith({ kind: "session", id: "s1", view: "ide" as never }));
  expect(focusedContent(useApp.getState())).toEqual({ kind: "session", id: "s1", view: "chat" });
});
```

(Use the file's existing helpers for building a layout; `layoutWith` stands for whichever one it already has.)

In `ViewSwitch.test.tsx`, replace the `show("ide")` case with a test that the switch renders exactly two buttons, "Chat" and the CLI label, and no "IDE".

- [ ] **Step 2: Run them to see them fail**

Run: `bun run test src/stores/app.test.ts src/features/panes/ViewSwitch.test.tsx`
Expected: FAIL (`view` is still `"ide"`; the IDE button still renders).

- [ ] **Step 3: Remove the editor**

Delete the folder and every reference listed above. Wherever layout content is read (the layout store's load or `focusedContent`), map `view: "ide"` to `"chat"`.

- [ ] **Step 4: Run every check**

Run: `bun run test && bun run build && bun run lint`, then `cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo test`
Expected: all pass. `grep -rn "monaco\|IdeView\|features/ide" src package.json` prints nothing. The only lint warning allowed is the known Prettier warning on the untracked `.claude/launch.json`.

- [ ] **Step 5: Commit**

```bash
git add -A src src-tauri package.json bun.lock vite.config.ts CLAUDE.md README.md README.es.md docs/DESIGN.md
git commit -m "refactor: remove the built-in code editor"
```

---

### Task 2: Editor detection and opening (backend)

**Files:**

- Create: `src-tauri/src/editors.rs`
- Modify: `src-tauri/src/lib.rs` (module + two commands registered), `src-tauri/src/commands.rs`, `src/lib/api.ts`
- Test: unit tests inside `editors.rs`

**Interfaces:**

- Consumes: `adapters::discovery::find_in` (the PATH search the CLI discovery uses).
- Produces:
  - Rust `pub struct Editor { pub id: &'static str, pub name: &'static str, launch: Launch }`, with `enum Launch { MacApp(PathBuf), Command(PathBuf) }`.
  - `pub fn detect(home: Option<&Path>, path: Option<&OsStr>) -> Vec<Editor>`, in the Global Constraints order.
  - `pub fn launch_args(editor: &Editor, folder: &Path) -> (PathBuf, Vec<OsString>)`: macOS gives `("open", ["-a", <bundle>, <folder>])`; elsewhere `(<command>, [<folder>])`.
  - Commands `editors_list() -> Vec<EditorInfo { id, name }>` and `editor_open(project_id: Uuid, editor_id: String) -> Result<(), ApiError>`. Opening resolves the project folder from storage, never from a path sent by the frontend.
  - TS `listEditors(): Promise<{ id: string; name: string }[]>` and `openInEditor(projectId: string, editorId: string): Promise<void>`.

- [ ] **Step 1: Write the failing tests** (in `editors.rs`, `#[cfg(test)]`)

- `detect_orders_by_the_fixed_list`: a temp dir holding fake executables `zed` and `code` gives ids `["vscode", "zed"]`.
- `detect_finds_mac_bundles` (`#[cfg(target_os = "macos")]`): a temp home with `Applications/Cursor.app/` gives `["cursor"]`.
- `detect_finds_nothing`: an empty PATH and home gives `[]`.
- `launch_args_pass_the_folder_as_one_argument`: a folder path containing spaces and `;` comes back as a single argument, unchanged.
- `editor_open_rejects_unknown_id`: `ApiError` code `editor.not_found`.

- [ ] **Step 2: Run them to see them fail**

Run: `cd src-tauri && cargo test editors`
Expected: FAIL to compile (the module doesn't exist).

- [ ] **Step 3: Implement `editors.rs` and the two commands**

Launch with `std::process::Command::new(program).args(args).spawn()`. Add `editor.not_found` and `editor.failed` to `ERROR_CODES` in `src/lib`, with en/es messages ("That code editor is no longer installed." / "Ese editor de código ya no está instalado."; "The code editor couldn't be opened." / "No se pudo abrir el editor de código.").

- [ ] **Step 4: Run the tests to see them pass**

Run: `cargo test editors && cargo clippy --all-targets -- -D warnings`. Also run `cargo test guard_credentials`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/editors.rs src-tauri/src/lib.rs src-tauri/src/commands.rs src/lib src/i18n
git commit -m "feat(editors): detect installed code editors and open a project in one"
```

---

### Task 3: Editor choice in Settings and the project right-click menu

**Files:**

- Create: `src/lib/editor.ts` (device preference), `src/features/settings/sections/Editor.tsx`, `src/components/ui/context-menu.tsx` (shadcn ContextMenu; adds `@radix-ui/react-context-menu`), `src/features/sidebar/OpenInEditor.tsx`
- Modify: `src/stores/settings.ts` (`SECTIONS` gains `"editor"` after `"appearance"`), `src/features/settings/SettingsPage.tsx`, `src/features/sidebar/ProjectGroup.tsx`, i18n
- Test: `src/lib/editor.test.ts`, `src/features/settings/settings.test.tsx`, `src/features/sidebar/ProjectGroup.test.tsx`

**Interfaces:**

- Consumes: `listEditors`, `openInEditor` (Task 2).
- Produces:
  - `editorPref(): string | null` and `setEditorPref(id: string): void` (localStorage `nexum.editor`).
  - `useEditor(): { editors: {id,name}[]; current: {id,name} | null; open(projectId: string): Promise<void> }`. `current` is the saved id if it is still installed, else the first found, else null. It lives in `OpenInEditor.tsx`; the Git card (Task 10) reuses it.

- [ ] **Step 1: Write the failing tests**

- `editor.test.ts`: `setEditorPref("zed")` then `editorPref()` returns `"zed"`.
- `ProjectGroup.test.tsx`:
  - `right-click shows Open in Cursor`: with editors `[cursor, zed]` and no saved preference, a right-click on the heading shows the menu item "Open in Cursor"; clicking it calls `openInEditor(projectId, "cursor")`.
  - `no editor shows a disabled item`: with `[]`, the item "No code editor found" is disabled.
  - `open failure reaches the error bar`: `openInEditor` rejects with `editor.failed`, and `useApp.getState().error` is set.
- `settings.test.tsx`: `editor section lists editors and saves the choice`: picking "Zed" sets `nexum.editor` to `zed`. With none found it shows "No code editor found on this computer."

- [ ] **Step 2: Run them to see them fail**

Run: `bun run test src/lib/editor.test.ts src/features/sidebar/ProjectGroup.test.tsx src/features/settings/settings.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

Add the shadcn ContextMenu wrapper in Nexum's token style. Wrap the project heading in it. The Editor section is a single Select of the found editors, with a lucide `CodeIcon`. New strings:

| Key                     | en                                                                   | es                                                                             |
| ----------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `sidebar.openIn`        | "Open in {{name}}"                                                   | "Abrir en {{name}}"                                                            |
| `sidebar.noEditor`      | "No code editor found"                                               | "No se encontró ningún editor de código"                                       |
| `settings.editor.title` | "Editor"                                                             | "Editor"                                                                       |
| `settings.editor.body`  | "The code editor that \"Open in…\" uses. Saved on this device only." | "El editor de código que usa «Abrir en…». Se guarda solo en este dispositivo." |
| `settings.editor.none`  | "No code editor found on this computer."                             | "No se encontró ningún editor de código en este equipo."                       |

- [ ] **Step 4: Run the tests to see them pass**

Run: the same command as Step 2, then `bun run lint`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A src package.json bun.lock
git commit -m "feat(sidebar): Open in editor from a project's right-click menu"
```

---

### Task 4: Blend tokens, attention split and sans-serif

**Files:**

- Modify: `src/index.css`, `src/theme-tokens.test.ts`, `src/components/ui/effort-slider.tsx:674`, `src/features/signin/SignInScreen.tsx` (remove the `serif` style), and every `src/**/*.tsx` that uses `primary` for a "needs you / running / focus" meaning
- Test: `src/theme-tokens.test.ts`

**Interfaces:**

- Produces: Tailwind classes `bg-attention`, `bg-attention-soft`, `text-attention`, `text-attention-text`, `border-attention`, `ring-attention`, and `--color-secondary` = secondary button colour. Tasks 6–11 use these.

- [ ] **Step 1: Write the failing tests** in `theme-tokens.test.ts`

- Replace `accent is lumesec violet` with `primary is monochrome`: in each theme, `--color-primary` equals `--color-foreground`.
- `attention is clay`: dark `#d97757`, light `#c6613f`; `--color-ring` resolves to attention.
- `no violet remains`: the CSS has no `8654fb` or `6219f3`, and `grep` over `src/` finds neither.
- `contrast meets AA`: a small `contrast(a, b)` helper (WCAG relative luminance; rgba composited over the theme background). Checked pairs, in both themes: foreground/background ≥ 4.5; muted-foreground/background ≥ 4.5; muted-foreground/card ≥ 4.5; attention-text/background ≥ 4.5; foreground/secondary ≥ 4.5; primary-foreground/primary ≥ 4.5; faint/background ≥ 3; attention/background ≥ 3; green and red on background ≥ 3.
- `no serif`: `SignInScreen.tsx` has no `serif` style, and `index.css` has no `serif` font family other than the `sans-serif` fallback.

- [ ] **Step 2: Run them to see them fail**

Run: `bun run test src/theme-tokens.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

1. Set the Global Constraints values for both themes. Add the attention tokens.
2. Re-tint `code`, `warn-*`, `caution` and `glint` to the warm neutrals.
3. If a listed pair fails contrast, adjust that one value by the smallest step and record it in the report.
4. Sort each `primary` use with `grep -rn "primary" src --include=*.tsx`:
   - buttons, toggles and selection stay `primary`;
   - permission-waiting, "Approval", running dots and pulses, and focus become `attention`.
   - Record the list of moved files in the report.
5. Make the sign-in headline `font-semibold`, using the sans font.

- [ ] **Step 4: Run every check**

Run: `bun run test && bun run build && bun run lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A src
git commit -m "feat(theme): Blend palette with a clay attention colour, sans-serif only"
```

---

### Task 5: Worker pages and the sync result page

**Files:**

- Modify: `worker/src/pages.ts` (`STYLE` dark and light values), `worker/test/pages.test.ts:37`, `src-tauri/src/sync/result_page.html` (`--acc` and neutrals) and its Rust test, if it pins the hex

**Interfaces:**

- Consumes: the Global Constraints values. The pages' `--primary` becomes the monochrome foreground; clay becomes `--focus`.

- [ ] **Step 1: Write the failing test**

Change the `pages.test.ts` expectation to `#141413` (dark background), `#d97757` (focus), and `not.toContain("#8654fb")`.

- [ ] **Step 2: Run it to see it fail**

Run: `cd worker && bunx vitest run test/pages.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Update both stylesheets. Primary buttons become light-on-dark (dark-on-light in the light media query). Focus rings use clay. The serif goes if present.

- [ ] **Step 4: Run the checks to see them pass**

Run: `cd worker && bunx vitest run && bunx tsc --noEmit`, then `cd ../src-tauri && cargo test sync`
Expected: PASS. Worker deploy is the owner's step (`cd worker && bunx wrangler deploy`); do not run it.

- [ ] **Step 5: Commit**

```bash
git add worker/src/pages.ts worker/test/pages.test.ts src-tauri/src/sync/result_page.html
git commit -m "feat(worker): Blend colours on the sign-in, privacy and phone pages"
```

---

### Task 6: Session cards, last activity and the Settled pile

**Files:**

- Modify: `src-tauri/src/sessions/mod.rs` (the `list` query adds `last_activity_at`), the `Session` struct and serializer, `src/lib/api.ts` `Session` (adds `lastActivityAt: number | null`), `src/features/sidebar/SessionRow.tsx`, `src/features/sidebar/ProjectGroup.tsx`, `src/features/sidebar/Sidebar.tsx`, i18n
- Create: `src/features/sidebar/settled.ts`
- Test: `src-tauri/src/sessions/mod.rs` tests, `src/features/sidebar/settled.test.ts`, `SessionRow.test.tsx`, `ProjectGroup.test.tsx`

**Interfaces:**

- Consumes: attention tokens (Task 4); `GitStatus.branch` for the project (already loaded for the heading's diff counts).
- Produces:
  - `lastActivityAt` = `(SELECT MAX(created_at) FROM messages WHERE session_id = sessions.id)`, as Unix ms in the API.
  - `cardState(s: Session, line: ReturnType<typeof sessionLine>, lastTurnEndedAt: number | null, now: number): { kind: "approval" } | { kind: "running" } | { kind: "done" } | { kind: "age"; ms: number }`.
  - `isSettled(s: Session, open: boolean, now: number): boolean`.

- [ ] **Step 1: Write the failing tests**

- Rust `list_reports_last_activity`: a session with messages at 100 and 250 lists `last_activity_at == Some(250)`; a session with none lists `None`.
- `settled.test.ts`:
  - `approval wins over running`: an open permission line with status running gives `approval`.
  - `done within 24h`: a turn ended `now - 1h` gives `done`.
  - `age after 24h`: a turn ended `now - 25h` gives `{ kind: "age" }`.
  - `stopped and error count as idle`.
  - `isSettled`: true for idle with last activity at `now - 25h`; false at `now - 23h`; false while running; false with an open question; for `lastActivityAt` null, uses `createdAt`.
- `SessionRow.test.tsx`:
  - `card shows title, state, branch and agent on two lines`;
  - `main-checkout session shows the project branch` (prop `projectBranch="main"`, `session.branch=null`).
  - Today's ⌘n, rename and drag tests keep passing unchanged.
- `ProjectGroup.test.tsx`:
  - `settled sessions fold into one row`: 3 sessions, 2 settled, shows one card plus "Settled 2 ›"; clicking it shows all three.
  - `the selected session never folds`.
  - `search shows settled matches` (via `Sidebar` with a query).

- [ ] **Step 2: Run them to see them fail**

Run: `cd src-tauri && cargo test sessions::`, then `bun run test src/features/sidebar`
Expected: FAIL.

- [ ] **Step 3: Implement**

The card follows the mockup:

- line 1: title, with the state on the right ("Approval" in `text-attention-text`; the running dot is `bg-attention` with a soft ring; "Done" in `text-green`; otherwise the age);
- line 2: branch, then agent, in `text-faint` mono.

The settled row is "Settled {{count}} ›" / "Archivadas {{count}} ›" (key `sidebar.settled`). "Done" uses `sidebar.done` ("Done" / "Listo") and "Approval" uses `sidebar.approval` ("Approval" / "Por aprobar"). Ages use the existing relative-time helper, if one exists; otherwise add `formatAge(ms)` beside `settled.ts`, with a test.

- [ ] **Step 4: Run the tests to see them pass**

Run: the same commands as Step 2, then `bun run lint && cargo clippy --all-targets -- -D warnings`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A src src-tauri/src/sessions
git commit -m "feat(sidebar): two-line session cards and a Settled pile per project"
```

---

### Task 7: Breadcrumb header

**Files:**

- Modify: `src/features/chat/ChatHeader.tsx` and its call sites, `src/features/panes/ViewSwitch.tsx` (smaller segmented style)
- Test: `src/features/chat/ChatHeader.test.tsx` (create if missing)

**Interfaces:**

- Consumes: project name (from the app store), session title.
- Produces: `ChatHeader` prop `projectName: string`.

- [ ] **Step 1: Write the failing test**

`header shows project / title with the switch on the right`: it renders "nexum", "/" and "Fix sign-in gate" in order. The view switch is the last element, and the account chip and CLI badge are still present.

- [ ] **Step 2: Run it to see it fail**

Run: `bun run test src/features/chat/ChatHeader.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

Breadcrumb in `text-muted-foreground`, with the title in `text-foreground font-medium`. The switch is a bordered segmented control (active segment `bg-muted`).

- [ ] **Step 4: Run the tests to see them pass**

Run: `bun run test src/features/chat src/features/panes`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A src/features/chat src/features/panes
git commit -m "feat(chat): project / session breadcrumb header"
```

---

### Task 8: "Worked for" fold, plain answers and the changed-files card

**Files:**

- Modify: `src/features/chat/transcript.ts` (new item kinds), `ChatTranscript.tsx`, `ToolRow.tsx`, i18n
- Create: `src/features/chat/WorkedFold.tsx`, `src/features/chat/ChangedFiles.tsx`
- Test: `src/features/chat/transcript.test.ts`, `ChatTranscript.test.tsx`

**Interfaces:**

- Consumes: transcript `Item`s (`tools`, `diff`, `turn` with `durationMs`), `TimedEvent.at`.
- Produces, in `buildTranscript` output (after a turn's items):
  - `{ kind: "worked"; key: string; durationMs: number | null; running: boolean; tools: ToolEntry[] }` replaces that turn's `tools` items, placed where the first one was;
  - `{ kind: "changes"; key: string; files: number; added: number; removed: number }`, right after the answer, when the turn had `diff` items.
  - `diffCounts(unified: string): { added: number; removed: number }`, which counts `+` and `−` lines and skips the `+++`/`---` headers.
  - Opening the diff calls the store's existing "show Changes" action.

- [ ] **Step 1: Write the failing tests** in `transcript.test.ts`

- `tools of one turn fold into one worked item`: two tool groups and a text in one turn give one `worked` (with both tools) and the text.
- `worked duration comes from turn end, else timestamps, else null`: one case for each.
- `running turn's fold is marked running` (no `turn` item yet).
- `changes sums the turn's diffs`: two diffs (+3 −1, +2 −0) give `{ files: 2, added: 5, removed: 1 }`.
- `diffCounts ignores headers`.

In `ChatTranscript.test.tsx`:

- `fold is closed when the turn ended and opens on click`;
- `answer has no bubble, user message has one` (class check against the bubble token).

- [ ] **Step 2: Run them to see them fail**

Run: `bun run test src/features/chat/transcript.test.ts src/features/chat/ChatTranscript.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

New strings:

| Key                       | en                        | es                             |
| ------------------------- | ------------------------- | ------------------------------ |
| `chat.workedFor`          | "Worked for {{duration}}" | "Trabajó {{duration}}"         |
| `chat.worked`             | "Worked"                  | "Trabajó"                      |
| `chat.changedFiles_one`   | "{{count}} changed file"  | "{{count}} archivo cambiado"   |
| `chat.changedFiles_other` | "{{count}} changed files" | "{{count}} archivos cambiados" |
| `chat.openDiff`           | "Open diff"               | "Ver cambios"                  |

Durations use "2m 14s" style, through the existing formatter in `format.ts` if it has one; otherwise add one there, with a test.

- [ ] **Step 4: Run the tests to see them pass**

Run: `bun run test src/features/chat`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A src/features/chat src/i18n
git commit -m "feat(chat): fold a turn's tools, plain answers, changed-files card"
```

---

### Task 9: Roomier composer

**Files:**

- Modify: `src/features/chat/Composer.tsx`, i18n (`chat.placeholder` changes)
- Test: `src/features/chat/Composer.test.tsx`

**Interfaces:**

- Consumes: primary token (Task 4).

- [ ] **Step 1: Write the failing test**

`composer shows the new placeholder and a round send button`:

- the placeholder is "Ask anything. @ files, / commands" (es: "Pregunta lo que sea. @ archivos, / comandos");
- the send button has the `rounded-full` class;
- no mic button renders.

Today's send, attach, mention and model-menu tests keep passing.

- [ ] **Step 2: Run it to see it fail**

Run: `bun run test src/features/chat/Composer.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

The composer:

- has a two-line minimum height, `rounded-[14px]` and the panel background;
- keeps attach and ＋ on the left;
- puts the model chip, then a 26px round primary send button, on the right.

- [ ] **Step 4: Run the tests to see them pass**

Run: `bun run test src/features/chat`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A src/features/chat src/i18n
git commit -m "feat(chat): roomier composer with a round send button"
```

---

### Task 10: Git actions card

**Files:**

- Create: `src/features/chat/GitCard.tsx`, `src/features/chat/GitCard.test.tsx`
- Modify: `src/features/chat/ChatView.tsx` (renders it at the top right of the chat), i18n

**Interfaces:**

- Consumes:
  - `useEditor()` (Task 3);
  - the project's `GitStatus` and its diff counts (as used by `ProjectGroup`);
  - the worktree base, the PR action and the error handling from `src/features/changes/WorktreeCard.tsx` (reuse its PR call, don't duplicate it);
  - `useBreakpoint()`.

- [ ] **Step 1: Write the failing tests**

- `shows open in editor, branch and uncommitted counts for a main-checkout session`;
- `worktree session shows Changes vs base and Open pull request`;
- `no changes reads No changes`;
- `hidden when the project is not a git repository`;
- `below the tablet breakpoint it collapses to an icon button that opens the same card`.

- [ ] **Step 2: Run them to see them fail**

Run: `bun run test src/features/chat/GitCard.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

New strings:

| Key               | en                    | es                          |
| ----------------- | --------------------- | --------------------------- |
| `git.changesVs`   | "Changes vs {{base}}" | "Cambios frente a {{base}}" |
| `git.uncommitted` | "Uncommitted changes" | "Cambios sin confirmar"     |
| `git.noChanges`   | "No changes"          | "Sin cambios"               |
| `git.openPr`      | "Open pull request"   | "Abrir pull request"        |

Reuse `sidebar.openIn` and `sidebar.noEditor`.

- [ ] **Step 4: Run the tests to see them pass**

Run: `bun run test src/features/chat src/features/changes`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A src/features/chat src/i18n
git commit -m "feat(chat): Git actions card with Open in editor and pull request"
```

---

### Task 11: Minimal approval card

**Files:**

- Modify: `src/features/chat/PermissionCard.tsx`, `src/features/chat/ChatView.tsx` (keyboard shortcuts), i18n
- Create: `src/features/chat/permissionText.ts`
- Test: `src/features/chat/permissionText.test.ts`, `PermissionCard.test.tsx`

**Interfaces:**

- Consumes: the `permission` item (`tool`, `input`, `state`), `onAnswer(requestId, "allow" | "always_allow" | "deny")`, the `client` display name.
- Produces: `describePermission(client: string, tool: string, input: unknown): { kind: "command" | "edit" | "web" | "other"; subject: string; detail: string | null; reason: string | null; added?: number; removed?: number }`.
  - The command comes from `input.command`.
  - An edit's path comes from `file_path`, `path` or `filePath`; its counts come from `old_string`/`new_string` line counts, or from `content` for a write.
  - A web request's subject is host and path, from `url`.
  - Any other tool takes its first string field.
  - `reason` comes from `input.description` when it is a non-empty string.
  - `subject` is capped at 200 characters with "…".

- [ ] **Step 1: Write the failing tests**

`permissionText.test.ts`:

- `Bash command with description`;
- `edit counts lines`: old "a\nb", new "a\nc\nd" gives +2 −1;
- `web url shows host and path`;
- `unknown tool uses the first string field`;
- `non-object input gives the tool name only`;
- `huge command is capped at 200 characters`;
- `missing description gives reason null`.

`PermissionCard.test.tsx`:

- `open card shows paragraph, question and two buttons`: for `bun run test`, it shows "Claude wants to run", inline code `bun run test`, "Allow Claude to run this command?", and the "Allow" and "Deny" buttons, with no visible keycap text;
- `Allow menu offers always allow`: opening ⌄ and choosing it calls `onAnswer(id, "always_allow")`;
- `answered card is one line` ("You allowed: bun run test").

ChatView tests:

- `Cmd+Enter allows the newest open card` (Ctrl+Enter when `isMac()` is false);
- `Esc denies the newest open card`;
- `Esc does nothing while a menu or dialog is open`;
- `Cmd+Enter in the composer sends when no card is open`.

- [ ] **Step 2: Run them to see them fail**

Run: `bun run test src/features/chat/permissionText.test.ts src/features/chat/PermissionCard.test.tsx src/features/chat/ChatView`
Expected: FAIL.

- [ ] **Step 3: Implement**

**Card style.**

- The card is `bg-card` with a border, `rounded-[14px]` and `px-4 py-3.5`.
- The paragraph is `text-muted-foreground`; code is inline in `bg-muted font-mono text-foreground`, and an edit's counts are in green/red mono.
- The question is `text-foreground`.
- The buttons are about 30px tall with `rounded-lg` and 13px text.
- Allow is primary and is joined to a ⌄ DropdownMenu trigger. Deny is secondary.

**Answered and phone answers.** Answered states keep today's strings. Answers from the phone keep working.

**Shortcuts.** Register them in ChatView. They act only when no Radix menu or dialog is open (check `document.querySelector('[role="menu"],[role="dialog"]')`). ⌘↵ goes to the card only when one is open.

**New strings** (es in Spanish):

| Key                  | en                                      |
| -------------------- | --------------------------------------- |
| `permission.run`     | "{{client}} wants to run"               |
| `permission.edit`    | "{{client}} wants to edit"              |
| `permission.open`    | "{{client}} wants to open"              |
| `permission.use`     | "{{client}} wants to use {{tool}}"      |
| `permission.askRun`  | "Allow {{client}} to run this command?" |
| `permission.askEdit` | "Allow {{client}} to make this edit?"   |
| `permission.askOpen` | "Allow {{client}} to open this page?"   |
| `permission.askUse`  | "Allow {{client}} to use {{tool}}?"     |

Today's `permission.allow`, `always` and `deny` are kept.

- [ ] **Step 4: Run every check**

Run: `bun run test && bun run build && bun run lint`, then `cd src-tauri && cargo test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add -A src
git commit -m "feat(chat): minimal approval card with Allow, Deny and keyboard shortcuts"
```
