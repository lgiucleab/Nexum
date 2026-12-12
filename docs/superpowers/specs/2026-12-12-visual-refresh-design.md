# Visual refresh ("Blend"): design

Date: 2026-12-12. Status: approved by the owner ("Approve, write design").
Approved mockup: `.superpowers/brainstorm/47980-1797098964/content/final-review-v4.html` (not committed). Earlier screens in the same folder: `color-direction.html` (Blend picked), `approval-card-v4.html` (approval card).

## Intent

The owner wants Nexum to stop looking like a generic violet app and to look like a blend of Anthropic's warmth and t3code's restraint (github.com/pingdotgg/t3code). This is the first of the t3code catch-up projects. It goes first because it touches every screen, so later features are built in the new look instead of being restyled.

## Goals

1. **Blend palette** replaces the violet everywhere: desktop app, sign-in screen, sync result page, worker pages (`/login`, `/privacy`, phone page). The dark theme is t3's quiet near-black with a slight warm tint; the light theme is warm off-white.
2. **Accent split.** Primary actions are monochrome (light button on dark, dark button on light). Clay orange is kept for what needs the user: waiting for approval, running, focus rings.
3. **Sans-serif only.** Inter for the interface, JetBrains Mono for code. The serif on the sign-in screen goes too.
4. **Project panel stays a project panel** (owner, 2026-12-12). Each project heading keeps its diff counts and "＋" for a new session, then its sessions, teams, terminals and commands. "Add project" stays at the bottom.
5. **Session cards.** Each session row becomes two lines: title with state on the right ("Approval" in clay, "Done" in green, otherwise the age such as "24m"), then branch and agent in faint text.
6. **Settled pile.** Inside each project, settled sessions fold into one "Settled N ›" row that expands in place.
7. **Breadcrumb header.** The chat header reads "project / session" with the Chat / Terminal switch on the right.
8. **"Worked for" fold.** All tool rows of one turn collapse into one line, "Worked for 2m 14s ›", which opens to show them. The agent's answer is plain text without a bubble; only the user's messages keep a bubble.
9. **Changed-files card** after a turn that changed files: "3 changed files +71 −2" and "Open diff", which opens the existing Changes view.
10. **Roomier composer.** Taller box, rounded 14px, placeholder "Ask anything. @ files, / commands", the model chip, a round send button. The outline mic (rounded capsule on a stand, the owner's chosen icon) is drawn only once voice input exists.
11. **Git actions card** at the top right of the chat: Open in {editor}, the branch, Changes vs the base branch with counts, and the PR action.
12. **Minimal approval card**, modelled exactly on the Claude app's next-step box (owner's screenshot): one muted paragraph that says what the agent wants and why, with the exact command, file path or address in inline code; one question in normal text; two small buttons, **Allow** (light, primary, with a small ⌄ for "Always allow in this project") and **Deny** (dark). No keycaps drawn; ⌘↵ allows and Esc denies (Ctrl+Enter on Windows and Linux). After an answer it shrinks to one dim line ("You allowed: bun run test").
13. **The built-in code editor (IDE view) is deleted** (owner, 2026-12-12). The view switch becomes Chat / Terminal.
14. **"Open in {editor}"** appears when you right-click a project heading. It opens the project folder in the user's code editor, named in the menu (for example "Open in Cursor").

## Non-goals

- New features. Voice input, the commit step of "Commit, push & PR", other Git hosts, and new agents are later projects. Their UI slots stay hidden until they exist.
- Layout changes beyond the list above (rail, Settings and Terminal views keep their structure and get only the new tokens).
- Native mobile apps.

## Anti-goals

- Any violet left anywhere a user can see it.
- Any serif font.
- Clay used as decoration: it only ever means "needs you", "running" or focus.
- An approval the user can't understand without opening something else: the card must name the exact command, file or address.
- Losing a behaviour or a test of today's screens, other than the removed code editor (search, ⌘1–9, collapse, teams, terminals, compare, hand-off, permissions answered from the phone).

## Constraints

All of CLAUDE.md: English and Spanish strings in `src/i18n/en.json` and `es.json` for every new text; macOS, Windows and Linux (shortcut labels and keys per platform); doc and header comments; tests; Conventional Commits.

## Approaches

1. **Swap token values and touch components where the layout changes** (picked). Nearly all colour comes from the shadcn tokens in `src/index.css`, so the palette is mostly a value change plus one new token for the accent split. Components change only for goals 4–12.
2. Rewrite the UI on a new component kit (for example t3's Base UI). Rejected: a full rewrite for a look the tokens already give.
3. Restyle per component with hard-coded colours. Rejected: breaks the light theme and the token tests.

## Design

### Tokens (`src/index.css`, `src/theme-tokens.test.ts`)

`--color-primary` today means both "primary action" and "needs you". It splits in two:

- `--color-primary` becomes **monochrome**: the foreground colour, with `--color-primary-foreground` the background colour.
- A new `--color-attention` (clay), `--color-attention-soft` and `--color-attention-text` carry "needs you", "running" and focus. `--color-ring` points to clay.

Each of today's ~150 `primary` uses gets sorted into one of the two by what it means. Buttons, active toggles and selected states use primary. Waiting-for-you dots, "Approval" states, running pulses and focus use attention.

Values from the approved mockup:

| Token            | Dark                    | Light                   |
| ---------------- | ----------------------- | ----------------------- |
| background       | #141413                 | #fbfaf7                 |
| card / panel     | #191918 (cards #1c1c1b) | #f4f3ee (cards #ffffff) |
| foreground       | #f2f1ec                 | #1a1a19                 |
| muted-foreground | #a6a49b                 | #66655f                 |
| faint            | #706e67                 | #9e9c94                 |
| border           | rgba(255,250,235,.07)   | #e7e5de                 |
| input            | rgba(255,250,235,.12)   | #d9d6cc                 |
| hover            | rgba(255,250,235,.055)  | #ecebe4                 |
| secondary button | #3a3a38                 | #e7e5de                 |
| attention (clay) | #d97757                 | #c6613f                 |
| attention-soft   | rgba(217,119,87,.13)    | rgba(198,97,63,.10)     |
| attention-text   | #e8a088                 | #a64d2f                 |
| green / red      | #7fbf8a / #e07a6e       | #3f8a52 / #c2463a       |
| bubble           | #1f1f1d                 | #f1f0ea                 |

The other existing tokens (code, warn, caution, glint) are re-tinted to sit on the warm neutrals. Every text/background pair must meet WCAG AA (4.5:1 for body text, 3:1 for large text and UI). The token test checks this.

### Fonts

Inter and JetBrains Mono as today. The serif style in `SignInScreen.tsx` is removed. The headline uses Inter semibold and the tagline uses Inter.

### Session cards and Settled (`features/sidebar/SessionRow.tsx`, `ProjectGroup.tsx`)

The two-line card replaces the one-line row. The ⌘n number and rename stay.

- **Second line:** the session's branch, or the project's current branch (from the git status Nexum already reads for the diff counts) for a session in the main checkout. Then the agent.
- **Last activity:** the time of the session's newest stored message (`created_at`), read by the backend. There is no schema change and no "opened" tracking (my call).
- **The state slot**, in order of priority:
  1. **Approval** (clay), when a permission question is open;
  2. a clay dot when running;
  3. **Done** (green), when the last turn ended within the past 24 hours;
  4. otherwise the age of the last activity.

  Stopped and failed sessions count as idle.

A session is **settled** when it is not running, has no open question, and its last activity is older than 24 hours (my call). Settled sessions fold into "Settled N ›" at the end of the project's sessions. Search results and the selected session always show, even when settled.

### Header (`features/chat/ChatHeader.tsx`)

The left side becomes "project / session title". The account chip and the CLI badge stay, but smaller. The Chat / Terminal switch and the actions (Compare) move to the right.

### Transcript (`ChatTranscript.tsx`, `ToolRow.tsx`, `TurnFooter.tsx`)

Each turn's tool rows render inside one fold: "Worked for {duration} ›". The fold is closed by default and open while the turn is running. The duration is the turn end's `duration_ms`. When that is missing, it is the time between the turn's first and last stored event. When neither is known, the line just reads "Worked ›". The answer renders without a bubble. The cost/limit footer line stays under the answer.

A changed-files card follows when the turn changed files. It shows the count, +/− and "Open diff". The counts are the sum of the turn's own `Diff` events: added and removed lines from their unified text. No new git command (my call).

### Composer (`Composer.tsx`)

Composer changes:

- minimum height of two lines and a 14px radius;
- the placeholder text from goal 10;
- the model chip on the right of the bottom bar, then the send button;
- the send button is a 26px circle in the primary (monochrome) colour.

Attachments and the ＋ menu stay on the left. The mic slot is not rendered in this project.

### Git actions card (new, `features/chat/GitCard.tsx`)

A floating card at the top right, shown only when the project is a Git repository:

- **Open in {editor}:** the same action as the project's right-click menu.
- **The branch.**
- **"Open pull request":** reuses `git/pr.rs`; shown only when the session has a worktree branch.
- **Changes, which open the Changes view:**
  - a worktree session shows "Changes vs {base} +A −R", using the worktree's base;
  - a session in the main checkout shows "Uncommitted changes +A −R", the same counts as the project heading;
  - with no changes, the row reads "No changes".

The row name becomes "Commit, push & PR" in the Git project. The card collapses to an icon when the window is narrower than the tablet breakpoint.

### Approval card (`features/chat/PermissionCard.tsx`)

The card layout follows goal 12. The paragraph is built from the request:

- **Command:** "{Agent} wants to run `{command}`" plus the agent's own description when the CLI sends one (Claude sends a description with each command).
- **File edit:** "{Agent} wants to edit `{path}` (+A −R)" plus the description when sent.
- **Web:** "{Agent} wants to open `{host/path}`".
- **Any other tool:** "{Agent} wants to use {tool}", then the most telling input field in inline code.

The "+A −R" on edits is computed from the edit's own input (old and new text) when the CLI sends it. Otherwise it is left out. A missing description just leaves the sentence short. Agents other than Claude often send none.

It never invents a reason. The question is "Allow {Agent} to run this command?" / "…make this edit?" / "…open this page?" / "…use {tool}?".

**"Always allow in this project" moves into a small "⌄" menu attached to Allow** (owner, 2026-12-12). Allow and its ⌄ form one split button. The menu has one item, "Always allow in this project", which answers `always_allow` exactly as today's button does. Saved rules in `sessions/rules.rs` are unchanged. There is still no Settings section for rules (not asked for).

Shortcuts: ⌘↵ / Ctrl+Enter = Allow and Esc = Deny. They act on the newest open card, and only while focus is not in a text field other than the composer. Phone and notification answers keep working.

### Removing the code editor

Everything that exists only for the IDE view goes:

- the `src/features/ide/` folder;
- the IDE button in `ViewSwitch`;
- `"ide"` in the view types (`stores/app.ts`, `stores/layout.ts`);
- the backend commands only it calls (project file read, write, create, rename and trash, and its shell panel), after checking that nothing else calls them;
- the `monaco-editor` dependency;
- the `ide.*` strings in both languages.

A layout or pane saved with the `ide` view opens as `chat`. Docs that describe the app as "a chat, an IDE or a terminal" change to "a chat or a terminal": `CLAUDE.md`, `README.md`, `README.es.md` and `docs/DESIGN.md`. The Changes view and its diffs are not part of the IDE and stay.

### Open in editor (owner: detect, with a Settings choice)

**Detection.** The backend looks for known code editors and returns those it finds, in this order:

1. VS Code
2. Cursor
3. Zed
4. Windsurf
5. Sublime Text
6. IntelliJ IDEA
7. WebStorm

Where it looks depends on the platform:

- **macOS:** the app bundle in `/Applications` or `~/Applications`, launched with `open -a <App> <folder>`.
- **Windows and Linux:** the editor's command on PATH (`code`, `cursor`, `zed`, `windsurf`, `subl`, `idea`, `webstorm`), found with the same PATH search the CLI discovery uses and launched with the folder as its argument.

Arguments are always passed as a list, never through a shell.

**Choice.** A new **Editor** section in Settings lists the editors found. The selected one is saved on this device. By default it is the first found.

**Menu.** Right-clicking a project heading opens a small menu whose first item is "Open in {name}". With no editor found, the item reads "No code editor found" and is disabled. The Git card's row does the same.

### Worker and sync pages (`worker/src/pages.ts`, `src-tauri/src/sync/result_page.html`)

These pages get the same values: dark Blend background, monochrome primary button and clay focus. The tests that pin the violet hex values change with them.

## Left to the builder

- Exact spacing and sizes, following the mockup.
- The worker pages and `result_page.html` don't use the Tailwind tokens: they get their own task with the same values.
- Where each of the ~150 `primary` uses in `src/` belongs (primary vs attention), using the rule above.
- How the Settled row animates (the existing collapse pattern).

## Open questions

None. My calls to check while reading:

- the Settled and Done thresholds are 24 hours;
- last activity comes from the newest stored message;
- turn diff counts are summed from the turn's `Diff` events;
- a session in the main checkout shows the project's branch and "Uncommitted changes".
