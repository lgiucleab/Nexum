# Browser (right panel): draft

Date: 2026-12-13. Status: **draft, not approved**. Nothing here is decided until the owner says so.
Mockup: `docs/superpowers/mockups/browser.html`. Brief for the session that builds it: `docs/superpowers/prompts/browser.md`.

## Intent

The right panel's menu will list Changes, Browser (⇧⌘B, Ctrl+Shift+B on Windows and Linux), Files, Terminal, Side chat and Background tasks, like the Claude desktop app. Browser shows a web page inside the right panel, mainly the project's dev server (`http://localhost:5173`), so the owner can watch a change land next to the chat that made it without switching windows.

## What exists to build on

- `src/features/changes/RightPanel.tsx`: the panel and its tab strip (`TABS`), `rightTab` in `src/stores/app.ts` (`"agent" | "changes" | "files"`), `rightTargets()` for "what the panel follows" (the focused session, else the active project).
- `src-tauri/tauri.conf.json`: the CSP already has `frame-src http://localhost:* http://127.0.0.1:*`, added for the IDE view's preview (`b1219f0`). The IDE view was deleted in `1b4a933`, but the CSP line stayed.
- `src/features/ide/urls.ts` (deleted in `1b4a933`, recoverable with `git show 1b4a933^:src/features/ide/urls.ts`): `localUrl(text)` finds the first `http://localhost:<port>` or `http://127.0.0.1:<port>` address in terminal output, ANSI codes stripped, with tests in `urls.test.ts`.
- `src/features/terminals/registry.ts`: every shell, saved command and CLI view lives here with its output; the place to watch for a dev server's printed address.
- Saved commands per project (`commands` in the store): "bun run dev" is usually one of them.
- `tauri-plugin-opener`: "Open in browser" (↗) for anything the panel won't show.
- `docs/superpowers/specs/2026-12-09-ide-mode-design.md`: the earlier preview's rules (sandboxed iframe, last printed localhost URL, ↻, ↗).

## Approaches

### 1. Sandboxed `<iframe>` in the main webview, local addresses only (recommended)

The panel renders an `<iframe sandbox="allow-scripts allow-same-origin allow-forms allow-modals">` pointed at a local address, with an address bar, ↻, back/forward (through the frame's own history, best effort), and ↗.

- For: no new dependency, no Rust, the CSP already allows it, it was built and worked before (IDE view). It lives inside React, so menus, dialogs and the panel's resize handle draw over it and around it normally. The same on all three OSes, because the frame is part of the app's own WKWebView / WebView2 / WebKitGTK page.
- Against: only pages that allow framing. Local dev servers almost always do; a page that sends `X-Frame-Options: DENY` or `frame-ancestors` shows a "This page can't be shown here, open it in your browser ↗" state instead. No external sites (by design, see Security). No devtools for the frame in release builds. Cross-origin, so Nexum can't read the page (also by design).

### 2. Tauri child webview laid over the panel

A second native webview (`WebviewBuilder` + `Window::add_child`, behind Tauri 2's `unstable` feature) placed exactly over the panel's content area.

- For: any site, real navigation and history, its own process context, devtools possible, not bound by the app's CSP or framing headers.
- Against: an `unstable` Tauri feature; a native view always sits on top, so Nexum's menus, toasts and dialogs can't overlap it (they must be hidden or the webview hidden while they show); its bounds have to follow every panel resize, layout change and window move; known rough edges with child webviews on Linux (WebKitGTK) and with DPI scaling on Windows; its own cookie store on disk, which would hold whatever the user signs into, so it would need an incognito/ephemeral data folder. Much more code, three platforms to test by hand.

### 3. No embedded page: a dev-server card that opens the system browser

The panel lists the addresses found in the project's terminals ("localhost:5173 from `bun run dev`") with ↗ and a running dot, and nothing renders inside Nexum.

- For: almost no code, no security surface, no webview limits.
- Against: it isn't what the owner asked for; the point is seeing the page next to the chat.

**Recommendation:** approach 1, with approach 3's address list built in (it is the empty state and the address picker). Approach 2 only if the owner wants external sites, and then as its own later project.

## Security

- **Origins:** `http://localhost:<port>`, `http://127.0.0.1:<port>` and `http://[::1]:<port>` only, a port required, matching the CSP. The address bar refuses anything else and offers ↗ instead. `https://localhost` (self-signed certificates fail inside webviews without a prompt) is an open question.
- **Nexum's own dev server:** in `bun run tauri dev` the app itself is served from `http://localhost:1420`. A same-origin frame of that page would reach `window.parent` and through it the IPC bridge. The panel must refuse the app's own origin (compare with `window.location.origin`), and a test must pin that.
- **IPC:** verify on all three OSes that `window.__TAURI_INTERNALS__` is not reachable from inside the frame (Tauri injects into the main frame; this must be checked, not assumed). Capabilities in `src-tauri/capabilities/default.json` stay scoped to the main window.
- **Credentials:** Nexum never fills, reads or stores anything typed into the page. Rule 2 is about CLI credentials, and the frame can't reach those, but a dev app's own sign-in cookie would live in Nexum's webview storage. That is the page's cookie, never read by Nexum; the owner should still decide whether to clear frame storage on quit (question 4).
- **No automation:** Nexum does not script, screenshot or read the page, and does not give the agent a way to. Pages run sandboxed with no `allow-top-navigation` and no `allow-popups-to-escape-sandbox`; links that open new windows go to the system browser.

## Cross-platform notes

- macOS (WKWebView): the app origin is `tauri://localhost`; framing `http://localhost` worked in the IDE view. Check that mixed-content rules don't block it in release builds.
- Windows (WebView2): the app origin is `http://tauri.localhost`; `localhost:<port>` is a different origin, fine. `[::1]` needs a check.
- Linux (WebKitGTK): the oldest engine of the three; modern dev servers' HMR websockets should be tested there (CI builds, the owner's machine runs it).
- Shortcuts: ⇧⌘B on macOS, Ctrl+Shift+B elsewhere. Ctrl+Shift+B is "bookmarks bar" in browsers but free in Nexum.

## Open questions for the owner

1. **Which addresses?** Proposed default: local only (`localhost`, `127.0.0.1`, `[::1]` with a port); anything else opens in the system browser.
2. **Where does the address come from?** Proposed default: the last local address printed by any terminal or saved command of the active project (restored `localUrl`), shown as chips when there are several; the user can type one.
3. **Per session or per project?** Proposed default: per project, since a dev server serves the project, not one chat. A worktree session's server on another port is just another chip.
4. **Frame storage on quit?** Proposed default: keep it while the app runs, clear frame site data on quit (so a dev app's sign-in doesn't linger). Needs a check that each OS lets Tauri clear it.
5. **Remember the address across restarts?** Proposed default: no, like the old preview; it comes back when the dev server prints it again.
6. **Start the dev server from the panel?** Proposed default: no "Run" button in v1; the empty state points at the project's saved commands.
7. **`https://localhost`?** Proposed default: not in v1.
8. **Viewport presets (mobile width)?** Proposed default: no; the panel is resizable.

## Non-goals

- External websites inside Nexum, or a general-purpose browser.
- Letting the agent see, click or screenshot the page (no browser automation, no MCP browser tool from Nexum).
- Devtools, bookmarks, tabs, downloads.
- Reading anything the page holds: cookies, storage, form values.

## Test ideas

- `localUrl` unit tests (restored), plus `[::1]` and the app-origin refusal.
- Address bar: refuses `https://example.com`, `file://`, `javascript:`, `http://localhost` without a port, and `window.location.origin`; offers ↗ for them.
- Store: the chip list follows terminal output per project; switching project switches chips.
- Component test: the iframe has exactly the agreed `sandbox` tokens and no `allow-top-navigation`.
- Manual on macOS, Windows, Linux: a Vite dev server loads, HMR updates without reload, `__TAURI_INTERNALS__` is undefined inside the frame, a page with `X-Frame-Options: DENY` shows the fallback state.
