# New Device Setup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After a device joins sync, a "Set up this device" dialog checks each synced account's CLI, installs it without admin rights or shows the steps, and offers the terminal sign-in.

**Architecture:**

- **Rust:**
  - `adapters/install.rs` holds a compiled-in table of official install methods and their no-admin preconditions.
  - `clients_check` reports install state per CLI.
  - `clients_install` runs the chosen method in a PTY.
- **Frontend:** a `SetupDevice` dialog in `src/features/accounts/` reuses `ConsentDialog`, the `Terminal` component and `SignInDialog`. The sync store opens it after the post-join merge.

**Tech Stack:** Rust (Tauri commands, `which`), React + Zustand + react-i18next, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-new-device-accounts-design.md`

## Global Constraints

- **No admin, ever:** no `sudo`, no elevation (owner's decision). A method is offered only when its precondition holds; otherwise the steps are shown.
- **Fixed commands:** commands come only from the compiled-in table, never from sync, the server or the webview. Every install is confirmed in `ConsentDialog` showing the exact command, and runs in a visible terminal.
- **Official sources only:**

  | CLI      | macOS / Linux                                                         | Windows                                            |
  | -------- | --------------------------------------------------------------------- | -------------------------------------------------- |
  | Claude   | `curl -fsSL https://claude.ai/install.sh \| bash`                     | `irm https://claude.ai/install.ps1 \| iex`         |
  | Codex    | standalone script (URL confirmed in Task 1), else npm `@openai/codex` | `irm https://chatgpt.com/codex/install.ps1 \| iex` |
  | Gemini   | npm `@google/gemini-cli`                                              | npm `@google/gemini-cli`                           |
  | OpenCode | `curl -fsSL https://opencode.ai/install \| bash`                      | npm `opencode-ai`                                  |

- npm methods need Node ≥ 20 and a user-writable `npm prefix -g`.
- **No credential access:** never touch CLI credential files; `tests/guard_credentials.rs` must pass.
- **Platforms and copy:** macOS, Windows and Linux. Every string goes in `en.json` and `es.json`; commands are code and aren't translated.
- **CLAUDE.md:** header and doc comments, English, Conventional Commits ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Mockup before building:** show the owner the expanded "Show steps" row before building it (Task 4, Step 1).

## Review Focus

1. **CLI installs fine but lands in a folder not on PATH** (e.g. `~/.opencode/bin`): after a 0 exit the row must turn "installed", not loop back to Install. Test in Task 1 (`known_dirs` includes the folder) and Task 4 (re-check after exit).
2. **Install exits non-zero, or the user closes the terminal mid-install:** the row returns to Install/Show steps with an error line, and the cached check is cleared. Test in Task 4.
3. **Accounts whose CLI can't report sign-in state** (`accountsStatus` returns `null` for Gemini and OpenCode): with the CLI installed, they show Sign in. They don't block the dialog from auto-closing, and they don't reopen it on every start. Test in Task 3.
4. **Two accounts on the same CLI:** one install covers both rows, and the check runs once per CLI, not per account. Test in Task 3.
5. **Windows user with no npm global write access, or Node 18:** they get steps, never an Install button that will fail. Test in Task 1.

---

### Task 1: Install methods and preconditions (Rust)

**Files:**

- Create: `src-tauri/src/adapters/install.rs`
- Modify: `src-tauri/src/adapters/mod.rs` (`pub mod install;`), `src-tauri/src/adapters/discovery.rs` (`known_dirs`)
- Test: unit tests in `install.rs`, plus the existing `discovery` tests

**Interfaces:**

- Produces:
  - Method type:
    ```rust
    #[derive(Debug, Clone, PartialEq, Eq, Serialize)]
    #[serde(tag = "kind", rename_all = "camelCase")]
    pub enum Method { Script { command: String }, Npm { package: &'static str, command: String } }
    ```
    `command` is the exact text shown in consent and run.
  - Node state: `pub enum NodeState { Ok, Missing, Old, NotWritable }`, serde `rename_all = "kebab-case"`.
  - Environment facts: `pub struct Env { pub windows: bool, pub has_curl: bool, pub node_major: Option<u32>, pub npm_prefix_writable: bool }`.
  - `pub fn methods(client: ClientKind, windows: bool) -> &'static [MethodSpec]` is the table in preference order. `MethodSpec` is internal: script text or npm package.
  - `pub fn pick(client: ClientKind, env: &Env) -> (Option<Method>, NodeState)` is pure: the first method whose precondition holds, plus the Node state.
    - Script on Unix needs `has_curl`; script on Windows has no precondition (PowerShell always exists).
    - npm needs `node_major >= 20 && npm_prefix_writable`.
  - `pub fn probe() -> Env` is the impure side:
    - curl via `which`;
    - `node --version` parsed to the major version;
    - `npm prefix -g`, with writability tested by creating and deleting a temp file in `<prefix>/lib/node_modules` (Unix) or `<prefix>` (Windows);
    - a 5 s timeout on each.
  - `known_dirs` gains `~/.opencode/bin` and Codex's standalone install folder (confirm it in Step 1).

- [ ] **Step 1: Confirm the sources.** Read the official pages for Codex (github.com/openai/codex README / install docs) and OpenCode (opencode.ai docs), and get:
  - Codex's macOS/Linux standalone install command, if any;
  - Codex's and OpenCode's script install folders.

  Write them into the table and `known_dirs` with a source-URL comment. If Codex has no standalone script for Unix, the Unix row is npm only.

- [ ] **Step 2: Failing tests** in `install.rs`:

```rust
#[test] fn claude_unix_with_curl_is_script() { assert!(matches!(pick(Claude, &unix(true, None, false)).0, Some(Method::Script{..}))); }
#[test] fn claude_unix_without_curl_has_no_method() { assert_eq!(pick(Claude, &unix(false, None, false)).0, None); }
#[test] fn gemini_needs_node_20() { assert_eq!(pick(Gemini, &unix(true, Some(18), true)), (None, NodeState::Old)); }
#[test] fn gemini_needs_writable_prefix() { assert_eq!(pick(Gemini, &win(Some(22), false)), (None, NodeState::NotWritable)); }
#[test] fn gemini_ok_is_npm() { assert!(matches!(pick(Gemini, &win(Some(22), true)).0, Some(Method::Npm{ package: "@google/gemini-cli", .. }))); }
#[test] fn opencode_windows_is_npm_not_script() { /* win(Some(22), true) → Npm "opencode-ai" */ }
#[test] fn no_command_contains_sudo() { for c in ALL { for w in [true,false] { for m in methods(c,w) { assert!(!m.text().contains("sudo")); } } } }
```

In `discovery` tests: `known_dirs_include_installer_folders` (`~/.local/bin`, `~/.opencode/bin`, Codex folder).

- [ ] **Step 3: Run** `cd src-tauri && cargo test install` → FAIL.
- [ ] **Step 4: Implement** `install.rs` and the `known_dirs` additions.
- [ ] **Step 5: Run** `cargo test` and `cargo clippy --all-targets -- -D warnings` → PASS, clean.
- [ ] **Step 6: Commit** `feat(accounts): official no-admin install methods per CLI`.

### Task 2: `clients_check` and `clients_install` commands

**Files:**

- Modify: `src-tauri/src/commands.rs`, `src-tauri/src/lib.rs` (register commands), `src/lib/api.ts`
- Test: `src-tauri/tests/clients_install.rs`

**Interfaces:**

- Consumes: `install::{pick, probe, Method, NodeState}`, `find_cli`, `open_pty` (Task 1, existing).
- Produces:
  - Rust:
    - `#[tauri::command] pub fn clients_check(client: ClientKind) -> ClientCheck`, where `ClientCheck { installed: bool, method: Option<Method>, node: NodeState }` (serde camelCase). It runs `find_cli` first, and `probe` only when the CLI isn't found.
      - shortcut: no cache, since probe runs only for missing CLIs on an explicit dialog open; add one if the dialog ever re-checks in a loop.
    - `#[tauri::command] pub fn clients_install(pty, client: ClientKind, cols, rows, on_output) -> Result<String, ApiError>`. It recomputes `pick(client, &probe())` on the Rust side (the webview never sends command text) and errors `clients.no_method` if there's none.
      - Script on Unix: `/bin/sh -c <command>`. Script on Windows: `powershell -NoProfile -ExecutionPolicy Bypass -Command <command>`.
      - Npm: the found `npm` binary with `install -g <package>`.
      - cwd is home. Returns the PTY id; the exit code arrives as `PtyMessage { kind: "exit", code }`.
  - TS (`api.ts`):
    ```ts
    export type InstallMethod =
      { kind: "script"; command: string } | { kind: "npm"; package: string; command: string };
    export type ClientCheck = {
      installed: boolean;
      method: InstallMethod | null;
      node: "ok" | "missing" | "old" | "not-writable";
    };
    export const clientsCheck = (client: ClientKind) =>
      call<ClientCheck>("clients_check", { client });
    export const clientsInstall = (
      client: ClientKind,
      cols: number,
      rows: number,
      onOutput: Channel<PtyMessage>,
    ) => call<string>("clients_install", { client, cols, rows, onOutput });
    ```
  - i18n: `errors.clients.no_method` (en: "No install method works here without admin rights. Follow the steps instead.", es: "Ningún método de instalación funciona aquí sin permisos de administrador. Sigue los pasos.").

- [ ] **Step 1: Failing test** `clients_install.rs`: `check_reports_installed_when_cli_on_path`. Make a temp dir with a fake executable named for the CLI (`.cmd` on Windows), put it first on PATH, and assert `installed == true && method == None`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** the commands and register them. **Step 4: Run** `cargo test` → PASS; `bun run lint` → clean.
- [ ] **Step 5: Commit** `feat(accounts): check and install CLIs from the app`.

### Task 3: Setup dialog state and trigger (store)

**Files:**

- Create: `src/stores/setup.ts`, `src/stores/setup.test.ts`
- Modify: `src/stores/sync.ts` (trigger), `src/stores/app.ts` only if account status loading must be exposed

**Interfaces:**

- Consumes: `clientsCheck` (Task 2); `accountsStatus`, `useApp` accounts (existing); `useSync` `mergeDue` / `sync://synced` (existing).
- Produces:
  - `useSetup` (Zustand), with:
    - `open: boolean`;
    - `rows: SetupRow[]`;
    - `load(): Promise<void>`, which calls `clientsCheck` once per distinct client and `accountsStatus` only for installed ones;
    - `show(): void`;
    - `close(dontShowAgain: boolean): void`;
    - `markSignedIn(accountId: string): void`;
    - `recheck(client: ClientKind): Promise<void>`.
  - Row type:
    ```ts
    export type RowState = "install" | "steps" | "installing" | "signIn" | "signedIn";
    export type SetupRow = { account: Account; check: ClientCheck; state: RowState };
    ```
  - `rowState(check, status)`:
    - not installed + method → `install`;
    - not installed + no method → `steps`;
    - installed + `status?.signedIn === true` → `signedIn`;
    - otherwise `signIn`. A null status (Gemini, OpenCode) is `signIn`.
  - `needsSetup(rows)` is true if any row is `install` or `steps`, or is `signIn` with a known false status. Unknown-status rows alone don't trigger it.
  - `localStorage["nexum.setupDevice.off"] = "1"` when "Don't show again" is ticked. Auto-open is skipped while it's set; `show()` (from settings) ignores it.
  - Trigger, in `sync.ts`:
    - `joinFinish` and `recover` success also set `setupDue: true`.
    - In the `sync://synced` listener: `if (mergeDue) loadMerge(); else if (setupDue) { set({setupDue:false}); void useSetup.getState().load().then(() => needsSetup(...) && !off && set open) }`.
    - On app start, if signed in and device ready, run the same check once.
  - Auto-close: when every row is `signedIn`, or every remaining non-signed-in row has an unknown status and its sign-in dialog has been completed (`markSignedIn`).

- [ ] **Step 1: Failing tests** (`setup.test.ts`, mocking `api`):
  - `rowState` truth table (the five cases above, plus a null status);
  - `two_accounts_same_cli_check_once` (`clientsCheck` called once for two Claude accounts);
  - `unknown_status_alone_does_not_trigger`;
  - `dont_show_again_skips_auto_open_but_show_still_opens`;
  - `opens_after_merge_not_before` (`mergeDue` true → the first synced runs loadMerge only; the second opens setup);
  - `closes_when_all_signed_in`.
- [ ] **Step 2: Run** `bun run test src/stores/setup.test.ts` → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(accounts): new-device setup state and trigger`.

### Task 4: `SetupDevice` dialog

**Files:**

- Create: `src/features/accounts/SetupDevice.tsx`, `src/features/accounts/InstallSteps.tsx`, `src/features/accounts/SetupDevice.test.tsx`
- Modify:
  - `src/features/market/ConsentDialog.tsx`: add `{ kind: "install"; command: string }` to `Consent`, reusing `market.consentTitle` with a new body key.
  - `src/App.tsx`: mount `<SetupDevice />`.
  - `src/features/sync/SyncSettings.tsx`: a "Set up this device" button in `Synced` calls `useSetup.getState().show()`.
  - `src/i18n/en.json`, `src/i18n/es.json`.

**Interfaces:**

- Consumes: `useSetup` (Task 3), `clientsInstall` (Task 2), `SignInDialog`, `Terminal`, `ConsentDialog` (existing).
- Produces:
  - `SetupDevice()`: a `Dialog` whose rows match the spec mockup (account colour dot, name, `t("clients.<client>")`, a state label, one button).
    - **Install** shows `ConsentDialog` inline in the row. Confirming expands a `Terminal` fed by `clientsInstall`. On `exit` with code 0 → `recheck(client)`; non-zero or null → the state goes back, with the line `setup.installFailed`.
    - **Show steps** expands `InstallSteps`.
    - **Sign in** opens `SignInDialog`; its `onClose` → `load()` (refreshes status) and `markSignedIn` for unknown-status accounts.
    - **Later** and a "Don't show again" checkbox → `close(checked)`.
  - `InstallSteps({ client, check }: { client: ClientKind; check: ClientCheck })`: numbered steps for the current OS (`isMac()` / Windows / Linux helpers from `src/lib`), each command in a `<code>` with a copy button.
    - Node `missing`/`old`: step 1 is "Install Node.js 20 or newer from nodejs.org", then the npm command.
    - `not-writable`: steps to set a user npm prefix (`npm config set prefix ~/.npm-global`, then add `~/.npm-global/bin` to PATH; on Windows the default `%APPDATA%\npm` is user-writable, so this case shows "Reinstall Node.js for your user only").
    - The last step is always "Click Check again" → `recheck`.
  - i18n keys under `setup.*`:
    - `title` "Set up this device"
    - `intro` "Your accounts are synced. Sign in to each one here."
    - `installed`, `notInstalled`, `needsNode`, `signedIn`, `install`, `showSteps`, `signIn`, `later`, `dontShowAgain`, `installFailed`, `checkAgain`
    - `step.node` "Install Node.js 20 or newer from nodejs.org."
    - `step.run` "Run this in a terminal:"
    - `step.prefix`, `step.reinstallNode`
    - `openFromSettings` "Set up this device"
    - `market.consentInstall` "Nexum will run this official install command in a terminal:"

    Spanish for every key in `es.json`.

- [ ] **Step 1: Mockup.** Show the owner a text mockup of a row expanded into Show steps (Gemini, Node missing, macOS), and of an Install row mid-install with its terminal. Wait for their OK before Step 2.
- [ ] **Step 2: Failing tests** (`SetupDevice.test.tsx`, mocked stores and api):
  - each row state renders its button;
  - Install → consent shows the exact `check.method.command`;
  - confirm → `clientsInstall` called;
  - exit 0 → `recheck` called;
  - exit 1 → `installFailed` shown and the Install button back;
  - Show steps lists the Node step when `node === "missing"`;
  - Later with the box ticked → `close(true)`;
  - every rendered string comes from i18n (ESLint `jsx-no-literals` passes).
- [ ] **Step 3: Run** `bun run test` → FAIL. **Step 4: Implement.** **Step 5: Run** `bun run test && bun run lint && bunx tsc --noEmit` → PASS.
- [ ] **Step 6: Manual check** in `bun run tauri dev` on this Mac: temporarily hide one CLI (an override path to a missing file isn't enough; use a test account on a client that isn't installed), open the dialog from settings, run Install, and see the row turn to Sign in. Screenshot for the owner.
- [ ] **Step 7: Commit** `feat(accounts): set up this device dialog`.

### Task 5: Docs

**Files:**

- Modify: `docs/DESIGN.md` (new-device flow), `README.md` / `README.es.md` (one line about the CLI install help, if they have a features list)

- [ ] **Step 1: Edit** the docs. **Step 2: Run** `bun run lint` → clean. **Step 3: Commit** `docs: new-device setup`.
