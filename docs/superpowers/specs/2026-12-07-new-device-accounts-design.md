# New device: install the CLIs and sign in to synced accounts

Builds on `2026-12-06-sync-design.md` (accounts already sync as metadata, never credentials) and `2026-12-07-cloudflare-sync-design.md`.

## Intent

All of the user's CLI accounts belong to their Nexum account and arrive on every device through sync. On a new device the user still has to sign in to each account by hand (CLAUDE.md rules 2 and 3). The owner wants the app to lead them through it: for each account, check that its CLI is installed; if not, install it for them when that needs no admin rights, or show the steps; then offer a button to sign in.

## Goals

- After this device joins sync, a **Set up this device** dialog opens if any synced account isn't signed in here.
- One row per account: name, CLI, install state, and one action.
- **Install** runs the CLI's official installer, but only when it works without admin rights.
- **Show steps** gives numbered, per-OS steps with copy buttons when an automatic install isn't possible.
- **Sign in** opens the existing terminal sign-in (`SignInDialog`).
- Rows update by themselves when a CLI is installed or an account is signed in.
- The dialog can be reopened from the sync settings. The rail's "Sign in on this device…" entry stays.

## Non-goals

- Installing Node, Homebrew, Git or anything other than the four CLIs. Missing Node means steps, not an install.
- Updating or uninstalling CLIs.
- Signing in without the user: every sign-in is the official CLI in the built-in terminal, started by a click.

## Anti-goals

- Anything that asks for admin rights or a password: no `sudo`, no Windows elevation prompt (owner's decision).
- Running an install command the user didn't see and confirm.
- Touching CLI credential files (`guard_credentials.rs` must keep passing).
- Installers from anywhere but each CLI's official source.

## Constraints

- macOS, Windows and Linux. Commands run through the built-in terminal's normal shell (bash/zsh on Unix, PowerShell on Windows), never assuming bash on Windows.
- Every string in `en.json` and `es.json`. The install commands themselves are code, not translated.
- Reuse what exists:
  - `adapters::discovery::find_cli` and `known_dirs` to detect the CLIs;
  - `ConsentDialog` (marketplace) for "This install runs a command";
  - the built-in terminal (`Terminal`, `PtyService`) to run it visibly;
  - `SignInDialog` and the account status check (`AccountStatus { signedIn }`).

## Approaches (owner's decision: dialog)

- **Dialog after joining (chosen):** done once per device, and it shows every account's state in one place.
- **Banner in the work area plus per-account rail menus:** less in the way, but the user has to hunt account by account.

## Design

### Screen

```
┌ Set up this device ─────────────────────────────────────┐
│ Your accounts are synced. Sign in to each one here.     │
│                                                         │
│ ● Work      Claude Code   ✓ installed     [ Sign in ]   │
│ ● Personal  Codex         ✗ not installed [ Install ]   │
│ ● Research  Gemini CLI    ✗ needs Node    [ Show steps ]│
│                                                         │
│                                          [ Later ]      │
└─────────────────────────────────────────────────────────┘
```

- **Row states, in order:**
  1. Not installed, can install: **Install**.
  2. Not installed, can't install: **Show steps**. The row expands into the numbered steps.
  3. Installing: the row expands into a built-in terminal (as `SignInDialog` shows one) running the command.
  4. Installed, not signed in: **Sign in**.
  5. Signed in: "✓ Signed in", no button.
- **Closing:** the dialog closes itself when every row is signed in. **Later** closes it; it opens again on the next start while any synced account is signed out here, until the user turns that off from the sync settings (engineer's call: one "Don't show again" checkbox).

### Install methods (no admin)

One table in Rust (`adapters/install.rs`), keyed by CLI and OS, in order of preference. A method is offered only if its precondition holds.

| CLI         | macOS / Linux                                                                   | Windows                                            |
| ----------- | ------------------------------------------------------------------------------- | -------------------------------------------------- |
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash`                               | `irm https://claude.ai/install.ps1 \| iex`         |
| Codex       | official standalone script (builder confirms the URL), else npm `@openai/codex` | `irm https://chatgpt.com/codex/install.ps1 \| iex` |
| Gemini CLI  | npm `@google/gemini-cli`                                                        | npm `@google/gemini-cli`                           |
| OpenCode    | `curl -fsSL https://opencode.ai/install \| bash`                                | npm `opencode-ai`                                  |

- **Preconditions:**
  - Script methods: `curl` (Unix) or PowerShell (Windows) is available. Both run as the user and install into the user's home.
  - npm methods:
    - Node ≥ 20 is found;
    - `npm prefix -g` returns a folder the user can write to. That is usually true on Windows (`%APPDATA%\npm`) and with Homebrew Node, and false with the system Node in `/usr/local` or `/usr`.
- **When no method qualifies:** the row shows steps instead. For a missing Node: install Node 20+ from nodejs.org, or set a user-level npm prefix. The steps are also the same commands, with copy buttons.
- **After an install:**
  - When the terminal process exits with 0, the app runs `find_cli` again.
  - `known_dirs` gains each installer's target folder, so a CLI the installer didn't add to PATH is still found. The folders are `~/.local/bin` (already there), `~/.opencode/bin` and Codex's folder (builder confirms both).
  - If the CLI is still not found, the row says so and shows the steps.

### Detection

- A command `clients_check(client)` returns:
  - `{ installed, path?, install: Method | null, node: "ok" | "missing" | "old" | "not-writable" }`.
  - It runs `find_cli` plus the precondition checks. Results are cached per app run, and cleared after an install.
- The dialog calls it for each distinct CLI among the synced accounts, and calls the account status check for installed ones.

### Trigger

- **When it opens:** when the sync engine finishes this device's first join or recovery, the app checks every synced account's status here. If any is signed out (or its CLI is missing), the dialog opens.
- **Reopening:** a "Set up this device" button in the Synced settings view opens it anytime.

### Safety

- **Confirmation first:** every Install goes through `ConsentDialog`, showing the exact command, then runs in that visible terminal. The user can stop it there.
- **Fixed commands:** commands come only from the compiled-in table; no command text comes from sync or the server.

### Tests

- Rust:
  - the method table and preconditions, using fake PATH, home and npm-prefix inputs, as `find_in` does;
  - `known_dirs` covering the new folders.
- Vitest:
  - the dialog's row states and transitions;
  - the trigger after join;
  - "Later" and "Don't show again";
  - i18n keys present in en and es.
- Manual: a fresh macOS, Windows and Linux user with no CLIs.

## Left to the builder

- Confirm the Codex standalone script URL for macOS/Linux, and the install folders for Codex and OpenCode.
- The exact Node version probe (`node --version`) and the npm-prefix writability check per OS.
- The wording of the steps for each OS, in en and es.
- A mockup of the expanded "Show steps" row before building it (CLAUDE.md).
