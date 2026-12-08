# Queued prompts and notifications: design

Status: approved by the owner on 2026-12-08 (mockup `.superpowers/mockups/phase5-queue.html`, "Looks good, build it"). The owner chose: continue the chat, Tauri's notification plugin, the queued prompt visible on every device, and "the device that queued it sends it; if that device is off, the next active device sends it". Calls marked _Claude's call_ were made while building.

## Intent

PROMPT.md module 7. When an account is out of room, the user writes the prompt now and Nexum sends it on the same account once the chosen limit window resets, so work continues without watching the clock. Switching accounts stays manual (CLAUDE.md rule 3): a queued prompt never moves to another account.

## Goals

- A clock button next to Send opens "Send when <account>'s limit resets" with the 5-hour and weekly windows and their reset times (from the latest usage reading). A window without a reading is disabled.
- The queued prompt shows as a card at the end of its chat, on every device, with Cancel and Send now. The sidebar row shows a clock badge with the earliest send time.
- At send time it is sent into the same chat, on the same account. If a turn is running, it waits for the turn to end.
- Notifications: "Queued prompt sent" when a queued prompt goes out; "Reply ready" when a turn ends while Nexum is not the focused window.

## Non-goals

- No automatic detection of "limit reached" (no recording of that CLI output exists). The user picks the window.
- No switching accounts, no editing a queued prompt (cancel and queue again), no in-app notification settings (the OS controls them).

## Who sends it

- The device that queued it sends it at `run_after`.
- Every other open device waits a 2-minute grace period, then may send it.
- Before sending, a device claims the item on the sync server (`queue_claim`, opaque id only). The first claim wins; claiming again from the same device also wins, so a retry after a failed send works. Without sync, the item is local and needs no claim.
- **Found while building:** a chat made on another device is read-only there, because `--resume` needs the CLI's local transcript (DESIGN.md, cross-device sync). So a backup device sends the prompt the way "Continue here" works. It summarizes the chat, opens a new chat in the same project on the same account, and sends the summary followed by the queued prompt. This costs one summary run.
- A backup device skips the item if it has no folder for the project, or if the account isn't signed in there.
- **Found in review:** a Cancel on one device can race a backup device's send if the deletion hasn't synced yet when the grace period ends. The claim can't prevent this (cancelling doesn't claim). The window is narrow: the cancel has to happen within seconds of the send, after the grace period.
- **Found in review:** a send counts as done when the CLI accepts the prompt, not when the reply succeeds. Items wait one minute past the reset to avoid racing the provider's own reset. A failed send waits 5 minutes before the runner tries again; Send now retries at once. A device that loses the claim shows "Another device is sending it." (_Claude's calls_)
- **Found while building:** devices have no names. The card says "Sends from this device" or "Sends from another device", the sidebar's existing wording. The mockup's "MacBook Pro" is not possible yet.

## Approaches

1. **Synced record + frontend runner (chosen).** `queue_items` becomes a synced record like saved commands. A 15-second timer in the frontend finds due items, claims and sends them through the normal send path, so the live chat streams as usual.
2. A Rust scheduler task that sends by itself. The UI would not see the live events of a send it didn't start (events reach the UI through the per-send channel), and it would need an event bridge.
3. A server-side scheduler. The server only holds ciphertext and cannot send anything to a CLI; ruled out.

## Decisions

- Table (replaces the unused one): `queue_items(id, session_id → sessions ON DELETE CASCADE, prompt, run_after, window, origin_device NULL = this device, created_at, updated_at)`. Sent and cancelled items are deleted; the deletion marker removes the card everywhere.
- Record kind `queue_item`. It is a child of its session for deletion cascades, and an orphan until its session arrives.
- Worker: `queue_claim({id})` stores `(id, device)` and answers `{won}`; rows older than 30 days are pruned on each claim (_Claude's call_).
- The runner timer is 15 s (_Claude's call_). The webview may slow timers while hidden; a minute's delay is acceptable.
- Notifications: `tauri-plugin-notification`; permission is asked the first time one is needed.

## Left to the builder

Component split, the clock icon, card styling within the mockup.
