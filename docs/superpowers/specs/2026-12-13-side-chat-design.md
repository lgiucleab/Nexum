# Side chat: design

Status: approved by the owner (2026-12-13), updated the same day for the
right panel's tabs (`2026-12-13-panel-tabs-design.md`). Builds on the draft
`docs/superpowers/specs/drafts/2026-12-13-side-chat-draft.md` and the mockup
`docs/superpowers/mockups/side-chat.html`.

## Intent

Ask a quick question beside the main chat (about the code, about what the main
chat is doing, or something unrelated) without interrupting it and without
the answer replacing it. It is the Side chat item of the right panel's +
card and menu (⌘; on macOS, Ctrl+; elsewhere), shown in a tab.

## Owner's decisions (2026-12-13)

1. **A real session** linked to its main chat, not a throwaway chat.
2. **Read only by default:** Plan mode, so it reads and answers but doesn't
   edit files beside the main chat. It can be switched per side chat, with a
   note that both chats would then edit one folder.
3. **Context only on click:** a side chat starts blank. An "Ask about this
   chat" chip adds a short summary of the main chat when clicked.
4. **Sidebar mark:** no row of its own. The main chat's row shows a small
   side-chat mark, and search (⌘K) still finds side chats.

5. **The tab follows the focused chat** (decided after the tabs shipped): a
   Side chat tab shows the side chat of whichever main chat has focus, the
   way the Changes and Files tabs follow the focused chat. It is a plain tab
   kind (`sidechat`) with no session id of its own.

## Tabs

- **Kind:** `sidechat` joins the tab kinds (`stores/tabs.ts`: the type, the
  saved-kinds list, `newTab`) and the panel's items. Saved tabs restore as
  before; a saved `sidechat` tab simply shows the focused chat's side chat.
- **+ card and menu:** Side chat goes below a divider, after the existing
  items, with its shortcut (⌘; / Ctrl+;), as in the Claude app's card. The
  in-panel menu (shown when the last tab is closed) lists it the same way.
- **Shortcut:** ⌘; follows the other item shortcuts (`panelShortcut`):
  switches to an open Side chat tab, else opens one, and focuses the side
  composer. When the Side chat tab is already shown and its composer has
  focus, ⌘; returns focus to the main composer instead of closing the panel.
- **Label:** the tab reads "Side chat"; it does not name the main chat (it
  changes with focus).
- **Several Side chat tabs** may exist (nothing prevents a second +), and
  they all show the same side chat. No extra rule is added for that.

## Calls taken from the draft's defaults

- **Account:** the main chat's account is preselected; any signed-in account
  whose client has chat can be picked by hand. It is never switched
  automatically when a limit is hit (rule 3).
- **One per main chat:** the panel shows the focused main chat's side chat,
  and switching panes switches side chats. "New side chat" starts a fresh
  one; the old one stays reachable from history.
- **Only for a session:** for a draft pane or a terminal, the panel offers to
  start a side chat in the project's folder instead.
- **Promote:** "Open as chat" moves a side chat into a pane as an ordinary
  chat and clears its link.
- **Teams:** a side chat is never a team member and gets no hand-overs.

## Approach

- **Storage:** a new nullable `parent_session_id` on sessions (a migration),
  set when a side chat is created and cleared on "Open as chat".
- **Folder:** the main chat's working folder (`work_dir`, so its worktree if
  it has one). A side chat never gets a worktree of its own.
- **Creation:** like a draft pane. The first message creates the session with
  Plan mode and the chosen account.
- **Rendering:** the existing chat components (transcript, permission cards,
  composer) in a compact style inside the 300px panel. The Git, queue and team
  pieces are left out.
- **Context chip:** uses the same summary path as "Continue here", with the
  summary placed in the side composer for the user to edit and send. It never
  sends by itself.
- **Send back:** an answer's "Send to main chat" puts the text into the main
  composer (prefill). It never sends.
- **Focus:** see Tabs above. Esc in the side composer returns focus to the
  main chat.
- **Sidebar and lists:** sessions with a parent are left out of the sidebar's
  rows, the Settled pile and the pane picker, and counted on the parent's row
  as the mark. Search keeps them, and opening a side chat from search shows it
  in its main chat's panel.

## Non-goals

Several side chats at once beside one main chat, side chats of side chats,
automatic context, running a side chat in its own worktree, team roles.

## Left to the builder

The mark's exact look (a small icon with a count, in the faint colour), and
the empty state's copy in en and es.

## Tests

- Migration: the existing sessions have no parent; creating a side chat sets
  it; "Open as chat" clears it.
- A side chat starts in Plan mode in the main chat's `work_dir`, with the
  account the user picked.
- Sidebar: side chats get no row; the parent shows the mark; search finds
  them.
- Panel: ⌘; opens or switches to the Side chat tab and focuses the side
  composer, a second ⌘; returns focus; switching panes shows the other
  chat's side chat in the same tab.
- Tabs: `sidechat` is saved and restored; the + card lists Side chat below a
  divider with its shortcut.
- "Ask about this chat" fills the composer and sends nothing; "Send to main
  chat" fills the main composer and sends nothing.
- No team hand-over ever goes to a side chat.
