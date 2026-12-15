# Menus, sidebar and Settings redesign

Owner request, 2026-12-14, with six reference screenshots. Decisions confirmed by the owner are marked (owner); the rest are Claude's calls.

## Goals

1. **Chat right-click menu** with every item working (owner: everything):
   Open PR (G) · Open in › · Pin (P) · Mark as unread (U) · Rename (R) · Fork (F) · Move to section › · Nest under › · Continue on another account › · Keep awake for this chat · Archive (A) · Delete (⌫).
   - "Continue in cloud" from the reference becomes "Continue on another account" (Nexum has no cloud; rule 1).
   - Open in: the CLI view, a new pane, the project in an editor.
   - Open PR: only for a chat in its own worktree (existing `git_open_pr`).
   - Fork: a new chat in the same project and account that starts with this chat's conversation (Claude: `--resume <id> --fork-session`; other CLIs: briefed like a side chat).
   - Pinned chats sort first in their project. Unread shows a dot until the chat is opened.
   - Archive hides the chat; each project gets a collapsed "Archived (n)" group to bring them back.
   - Delete asks first, stops the CLI and removes the chat and its messages; a chat with its own worktree also offers to remove the worktree.
   - Sections: named groups inside a project (create, rename, delete; deleting a section moves its chats back to the project).
   - Nest under: shows the chat indented under another chat of the same project. Separate from side chats (`parent_session_id`).
   - Keep awake: while that chat is running, the computer does not sleep.
   - The project heading gets a right-click menu too (Open in editor, New session, New section, Remove project).
2. **Profile menu** on the profile button (owner: More submenu): email · Settings ⌘, · Profile · Language · Help › · Send feedback · Limits · Plugins · Get the phone app · More › (less-used screens: Review, Shared settings, Set up this device) · Log out.
3. **Rail removed.** Accounts move to Settings › Accounts (with each one's 5-hour usage), Limits and Plugins open from the profile menu and Settings.
4. **Title bar removed.** The panes (layout) button moves to the top of the sidebar, next to the sidebar toggle; on macOS that strip leaves room for the traffic lights and drags the window.
5. **Sidebar bottom**: the profile picture with the user's name replaces "Add project"; adding a project is a "+" beside the Projects heading.
6. **Settings is a floating window** (owner) like the reference: search box, sections grouped with separators, rows of title / description / control, closed with ✕ or Esc.

## Constraints

- Rules in CLAUDE.md: English and Spanish strings, macOS / Windows / Linux, no credentials read, comments.
- Sessions sync between devices: new session fields and deletions must sync.
