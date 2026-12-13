# Browser panel: design

Status: for the owner's approval. Builds on the draft
`docs/superpowers/specs/drafts/2026-12-13-browser-draft.md` and the mockup
`docs/superpowers/mockups/browser.html`.

## Intent

See the project's running dev server next to the chat, without switching to
another app and without the page replacing the chat. It is the Browser item of
the right panel's menu (⇧⌘B, Ctrl+Shift+B elsewhere).

## Owner's decisions (2026-12-13)

1. **Any website** (changed later the same day; it was local addresses
   only). Every `http` and `https` page loads, inside the right panel.
2. **Addresses come from terminals.** When a project's terminal or saved
   command prints a local address, it appears as a chip; the user can also
   type any address.
3. **Per project.** One browser state per project. A worktree's server on
   another port is another chip.
4. **A Run button.** When nothing is being shown, the panel offers to start
   the project's dev server.
5. **Inside the panel, with a real browser view** (not a separate window),
   accepting that it needs Tauri's `unstable` feature and that nothing can
   draw over it.

## Approach

An `<iframe>` can't do decision 1: most sites refuse framing
(`X-Frame-Options`, `frame-ancestors`). So the page is a native child webview
(Tauri's multi-webview, behind the `unstable` cargo feature) added to the main
window and kept exactly over the panel's content area.

- **Placement:** the panel's content area reports its rectangle (a
  `ResizeObserver` plus window resize) and the backend moves and sizes the
  webview to it. The webview is hidden while the panel is closed or sliding,
  while another menu item is open, and while anything would sit on top of it:
  Settings, a modal dialog, or a menu or popover that reaches into the panel.
- **No access to Nexum:** the webview's label is in no capability, so a page
  can't call any Nexum command, and no script of Nexum's is injected except
  the back, forward and reload calls. A test reads the capability files and
  fails if any of them grants that label anything.
- **Navigation:** `http` and `https` only. Other schemes (`javascript:`,
  `file:`, `data:`, `tauri:`, custom schemes) are refused, as is Nexum's own
  address. Links that open a new window load in the same view. The address
  field shows the page's real current address, reported by the webview on
  each navigation.
- **Toolbar:** back, forward, reload, the address field (an address without a
  scheme gets `https://`; a local `host:port` gets `http://`), and ↗ to open
  the current page in the system browser.
- **Chips and Run:** as before. Local addresses printed by the project's
  terminals and saved commands are chips, newest first, at most five. With no
  address yet, the empty state shows Run.
  - One saved command: Run starts it (the existing `runCommand`, in its own
    terminal as today).
  - Several: Run opens a small menu of them.
  - None: Run is replaced by "Add a command", which opens the project's saved
    commands.
- **State:** the current address per project lives in the store while the app
  runs; nothing is saved across restarts. One webview is shared and loads the
  focused project's address.
- **Site data:** cookies and sign-ins made inside the panel stay in the
  system webview's store, as in a browser. Nexum never reads them.

## Non-goals

Viewport presets, devtools, tabs, downloads, clearing the webview's site data on quit (v1 leaves it as the system
webview keeps it), screenshots.

## Left to the builder

How the store keeps terminal output for detection (reuse whatever terminals
already buffer); exact empty-state copy (en and es); the icon (lucide
`Globe`).

## Tests

- The address guard: `http` and `https` accepted; other schemes and the
  app's own address refused; scheme completion (`example.com` → https,
  `localhost:5173` → http).
- No capability grants the browser webview's label anything.
- Detection on recorded terminal output with ANSI colours, several
  addresses, and repeats.
- The panel: ⇧⌘B opens Browser; a chip click shows that address; Run with
  one, several or no saved commands; the webview hides while Settings or a
  dialog is open.
