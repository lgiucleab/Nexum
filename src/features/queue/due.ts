/**
 * Which queued prompts this device should send now. The device that queued
 * an item sends it at `runAfter`; any other device waits `GRACE_MS` more, so
 * it only steps in when the first device is off.
 */
import type { AccountStatus, Project, QueueItem, Session } from "../../lib/api";

/** How long another device waits before sending an item it didn't queue. */
export const GRACE_MS = 2 * 60_000;

/** What `dueItems` needs to know about this device. */
export type DueContext = {
  sessions: Session[];
  projects: Project[];
  status: Record<string, AccountStatus | "unknown">;
};

/** The items due on this device at `now` (Unix ms). */
export function dueItems(items: QueueItem[], ctx: DueContext, now: number): QueueItem[] {
  return items.filter((q) => {
    const s = ctx.sessions.find((x) => x.id === q.sessionId);
    if (!s || s.status === "running") return false;
    const mine = q.originDevice === null;
    if (now < q.runAfter + (mine ? 0 : GRACE_MS)) return false;
    // A chat from another device continues here: that needs the folder and a signed-in account.
    if (s.originDevice === null) return true;
    const path = ctx.projects.find((p) => p.id === s.projectId)?.path;
    const st = ctx.status[s.accountId];
    return !!path && st !== "unknown" && st?.signedIn === true;
  });
}
