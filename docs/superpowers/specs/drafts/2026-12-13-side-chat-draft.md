# Side chat (right panel): draft

Date: 2026-12-13. Status: **draft, not approved**. Nothing here is decided until the owner says so.
Mockup: `docs/superpowers/mockups/side-chat.html`. Brief for the session that builds it: `docs/superpowers/prompts/side-chat.md`.

## Intent

A second, lightweight chat in the right panel (⌘;, Ctrl+; on Windows and Linux), beside the main chat, for a quick question that shouldn't derail the main conversation: "what does this error mean", "where is X defined", "is this approach sane". Same project, possibly another account or provider. It never replaces the main chat or takes its pane, and the main chat keeps focus unless the user moves it.

## What exists to build on

- Sessions: `src-tauri/src/sessions/mod.rs` (`Session`, `SessionStatus`, `NewSession`, `set_handed_to`), `sessions/service.rs` (`SessionService`, `work_dir`, `waiting`), one `AgentAdapter` per CLI in `src-tauri/src/adapters/` (`claude.rs`, `opencode.rs` over `acp.rs`), each with `one_shot` as well as long sessions.
- Chat UI: `src/features/chat/` (transcript, composer, permission card, turn footer); panes in `src/features/panes/` (`Pane.tsx`, `PaneGrid.tsx`) show a session by id, so a chat component can already render any session anywhere.
- Store: `src/stores/app.ts` (`sessions`, `events`, `focusedContent`, `rightTargets`, `rightTab`, `prefill`, `continuing`, `handOff`).
- Context carry-over: "Continue here" and "Hand off" already make a summary of a chat with a one-shot call and put it in another composer (`continuing`, `prefill`).
- Compare (`src/features/compare/`): two chats sending one prompt; a precedent for two live chats on one project.
- Accounts are always picked by hand (rule 3); the new-session picker already asks project, account, model and worktree.

## Approaches

### 1. A real session, marked as a side chat of its main chat (recommended)

Creating a side chat makes an ordinary session with a new nullable `parent_session_id` (the main chat it sits beside). The right panel renders it with the existing chat components in a compact style.

- For: history, resume, permission cards, cost, limits, search (⌘K) and the phone all work with no new path, because it is just a session. Any provider that has chat works (Claude, OpenCode today). It survives restarts.
- Against: one schema column and a sidebar decision (show side chats under their parent, or hide them). Two CLIs in the same folder can both edit files, so the default permission mode matters (question 3).

### 2. An ephemeral one-shot chat

No session row: each question goes through the adapter's `one_shot` with the side chat's own earlier turns (and optionally the main chat's summary) on stdin; the conversation lives in memory.

- For: lighter, nothing in the sidebar, nothing stored, can't edit files if run read-only.
- Against: no permissions UI, no resume, the whole context resent each turn (costs usage), lost on restart, a second chat code path to maintain, and Codex/OpenCode one-shots behave differently from Claude's.

### 3. The panel just hosts any session

The panel gets a session picker and shows whichever existing session the user chooses, like a fourth pane.

- For: least code (reuse `Pane`).
- Against: it's the split grid again in a narrower place; nothing makes it "side" (no link to the main chat, no light defaults), so it doesn't answer "a quick question beside this chat".

**Recommendation:** approach 1. It reuses the whole session stack, and the "lightweight" part comes from defaults (read-only mode, no worktree, compact UI), not from a second engine.

## Proposed shape (approach 1)

- **Open:** ⌘; or the menu. With no side chat for the focused main chat, the panel shows a one-line picker: account (manual, defaults to the main chat's account), then the composer. The first message creates the session, like a draft pane does today.
- **Folder:** the main chat's working folder (`work_dir`, so its worktree if it has one), never a new worktree.
- **Mode:** Plan only / read-only by default, so it can read and answer but not edit beside the main chat (question 3).
- **One per main chat:** the panel shows the focused chat's side chat; switching panes switches side chats. "New side chat" replaces it (the old one stays in history).
- **Context:** an "Ask about this chat" chip puts a short summary of the main chat into the side composer using the "Continue here" summary path. Off unless clicked, since it costs a one-shot call.
- **Send back:** an answer's "Send to main chat" puts it in the main composer's prefill (never sends by itself).
- **Focus:** ⌘; toggles focus between the main composer and the side composer; Esc returns to the main chat.

## Open questions for the owner

1. **Session or ephemeral?** Proposed default: a real session (approach 1).
2. **Sidebar:** Proposed default: side chats don't get their own row; the parent's row shows a small "1 side chat" mark, and ⌘K search still finds them.
3. **Default permission mode:** Proposed default: Plan only (read-only). The user can switch, with a note that two chats will edit one folder.
4. **Account and provider:** Proposed default: preselect the main chat's account; any signed-in account with chat can be picked by hand. Never switched automatically when a limit is hit (rule 3).
5. **One side chat per main chat, or several?** Proposed default: one at a time, older ones reachable from history.
6. **Context from the main chat:** Proposed default: none by default; "Ask about this chat" adds a summary on click.
7. **A side chat for a draft pane or a terminal?** Proposed default: only for a session; for anything else the panel offers to start one in the project's folder.
8. **Promote to a full chat:** Proposed default: yes, "Open as chat" moves it into a pane and clears `parent_session_id`.
9. **Teams:** Proposed default: a side chat is never a team member and gets no hand-overs.

## Non-goals

- Replacing Compare or the split grid.
- Automatic routing of questions to "the cheapest account" or any automatic account choice.
- Sharing one CLI process between the main and side chats.
- Terminal (CLI) view inside the panel for the side chat in v1.

## Test ideas

- Storage: `parent_session_id` migration; deleting a main chat keeps or deletes its side chat (whichever the owner picks); `list` filters side chats out of the sidebar rows.
- Service: a side chat starts in the parent's `work_dir` and with the read-only mode by default.
- Store: the panel follows `focusedContent`; switching panes switches side chats; ⌘; and Esc move focus as specified.
- Component: the compact chat renders permission cards and turn footers like the main one; "Send to main chat" fills `prefill` and never sends.
- Rule 3 guard: no code path picks an account for a side chat without a user action.
