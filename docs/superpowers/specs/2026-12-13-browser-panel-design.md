# Browser panel: design

Status: for the owner's approval. Builds on the draft
`docs/superpowers/specs/drafts/2026-12-13-browser-draft.md` and the mockup
`docs/superpowers/mockups/browser.html`.

## Intent

See the project's running dev server next to the chat, without switching to
another app and without the page replacing the chat. It is the Browser item of
the right panel's menu (⇧⌘B, Ctrl+Shift+B elsewhere).

## Owner's decisions (2026-12-13)

1. **Local addresses only.** `http://localhost`, `http://127.0.0.1` and
   `http://[::1]`, each with a port. Any other address, and any link the page
   opens to another site, goes to the system browser.
2. **Addresses come from terminals.** When a project's terminal or saved
   command prints a local address, it appears as a chip; the user can also
   type one.
3. **Per project.** One browser state per project. A worktree's server on
   another port is another chip.
4. **A Run button.** When nothing is being shown, the panel offers to start
   the project's dev server.

## Approach

A sandboxed `<iframe>` inside the right panel. The other options (a native
child webview, an external browser window) were set aside in the draft: a
native webview needs Tauri's unstable feature, nothing can draw over it, and it
is rough on Linux.

- **Frame:** `sandbox="allow-scripts allow-forms allow-same-origin allow-popups"`;
  the CSP in `tauri.conf.json` already allows framing localhost (`frame-src`).
  Popups and `target=_blank` links open in the system browser.
- **The app's own address is refused.** In `bun run tauri dev` the app itself
  is served from `localhost:1420`; the panel must never frame it, because a
  framed page on the app's origin could reach its IPC bridge. The refused
  address comes from the app's own location at run time, not a hard-coded
  port.
- **Address detection:** restore the deleted IDE view's `localUrl` helper
  (`git show 1b4a933^`) and run it over the output of the project's terminals
  and saved commands. The newest address is selected unless the user picked
  one. Chips list each distinct address, newest first, at most five.
- **Toolbar:** back, forward, reload, the address field (only local addresses
  accepted; anything else shows a short "Opens in your browser" hint and
  opens there), and ↗ to open the current address in the system browser.
- **Run:** with no address yet, the empty state shows Run.
  - One saved command: Run starts it (the existing `runCommand`, in its own
    terminal as today).
  - Several: Run opens a small menu of them.
  - None: Run is replaced by "Add a command", which opens the project's saved
    commands.
    Once the command prints an address, it appears and is shown.
- **State:** the chosen address per project lives in the store while the app
  runs; nothing is saved across restarts.

## Non-goals

Any website beyond local addresses, `https://localhost`, viewport presets,
devtools, clearing the frame's site data on quit (v1 leaves it as the system
webview keeps it), screenshots.

## Left to the builder

How the store keeps terminal output for detection (reuse whatever terminals
already buffer); exact empty-state copy (en and es); the icon (lucide
`Globe`).

## Tests

- The address guard: local hosts with a port accepted; other hosts,
  `https`, no port, `javascript:` and the app's own origin refused.
- Detection on recorded terminal output with ANSI colours, several
  addresses, and repeats.
- The panel: ⇧⌘B opens Browser; a chip click shows that address; Run with
  one, several or no saved commands; a non-local address opens the system
  browser instead of the frame.
