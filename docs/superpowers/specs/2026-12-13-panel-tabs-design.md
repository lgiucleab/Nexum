# Right-panel tabs: design

Status: approved by the owner on 2026-12-13, from the sketch shown in the
conversation.

## Intent

Keep several things open in the right panel at once (two web pages, a file
and Changes) and switch between them with tabs, like the preview pane of the
Claude desktop app.

## Owner's decisions (2026-12-13)

1. **Everything can be a tab:** each file preview, each browser page,
   Changes, Files, Terminal, Agent and (once built) Side chat. Several browser
   tabs and several file tabs can be open at once.
2. **+ shows the menu:** a new tab opens on today's menu (Changes, Browser,
   Files, Terminal, Agent). Picking an item fills that tab.
3. **Per project:** each project keeps its own tabs; switching projects
   swaps them.
4. **Restored after a restart:** the tabs and the active one come back.
   Terminals start fresh and browser pages reload.

## Calls made in the sketch

- **Shortcuts** (⇧⌘D, ⇧⌘B, ⇧⌘F, ⌘J, later ⌘;) switch to an open tab of that
  kind, or open a new tab with it. Pressing it again while that tab is active
  still closes the panel, as today.
- **Files:** clicking a file switches to its tab if it is already open;
  otherwise it opens a new tab. Changes and Files list rows behave the same.
- **Closing:** × on the active tab (and on hover for the others); a middle
  click closes too. Closing the last tab leaves one new tab on the menu.
- **Overflow:** the tab row scrolls sideways; labels are shortened with an
  ellipsis and show the full name on hover.
- **Labels:** a file's name, a page's host and port (or title once loaded), or
  the item's name.

## Approach

- **Store:** per project, an ordered list of tabs
  `{ id, kind: "menu" | "changes" | "files" | "terminal" | "agent" | "browser" | "preview", … }`
  plus the active tab id. A browser tab carries its own address; a preview tab
  carries its target and path. This replaces `rightTab` and `preview`, and the
  Browser's per-project address moves into its tab.
- **Persistence:** the tab lists and active ids are saved the way the right
  panel's width is (localStorage), without terminal state. Tabs whose project
  no longer exists are dropped on load.
- **Browser tabs share one native webview:** it shows the active browser
  tab's page and loads that tab's address when it becomes active. The
  project-tagging that drops late page reports is extended to tab ids, so a
  report never lands in another tab.
- **Terminal tabs:** each Terminal tab opens its own shell. Closing the tab
  closes that shell; hidden tabs keep their shell running.
- The tab row reuses the menu's row style: a 7px-radius active tab with the
  muted fill, faint icons, and no clay.

## Non-goals

Dragging tabs to reorder them or out into the main area, pinning, splitting
the panel, and sharing tabs between projects.

## Tests

- Opening an item from a new tab fills it; + adds a menu tab.
- Each shortcut switches to an existing tab of its kind, else opens one; a
  repeat closes the panel.
- A file click reuses that file's open tab.
- Closing tabs, including the last one; the active tab moves to a neighbour.
- Tabs are kept per project and restored after a store reload; missing
  projects are dropped.
- Browser: switching between two browser tabs loads each one's address; a
  late page report for an inactive tab is dropped.
- Each Terminal tab has its own shell, and closing the tab ends it.
