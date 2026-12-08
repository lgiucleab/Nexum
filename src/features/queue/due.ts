/**
 * Which queued prompts this device should send now. The device that queued
 * an item sends it at `runAfter`; any other device waits `GRACE_MS` more, so
 * it only steps in when the first device is off. One item per chat at a
 * time: the next one waits until the first one's turn has ended.
 */
import type { AccountStatus, Project, QueueItem, Session } from "../../lib/api";

/** How long another device waits before sending an item it didn't queue. */
export const GRACE_MS = 2 * 60_000;

/** What `dueItems` needs to know about this device. */
export type DueContext = {
  sessions: Session[];
  projects: Project[];
  status: Record<string, AccountStatus | "unknown">;
  /** Terminal keys that are running (`cli:<session>` = the chat is in the CLI view). */
  running: Record<string, boolean>;
};

/** The items due on this device at `now` (Unix ms); `Infinity` ignores the time ("Send now"). */
export function dueItems(items: QueueItem[], ctx: DueContext, now: number): QueueItem[] {
  const taken = new Set<string>();
  return [...items]
    .sort((a, b) => a.runAfter - b.runAfter)
    .filter((q) => {
      if (taken.has(q.sessionId)) return false;
      taken.add(q.sessionId);
      return ready(q, ctx, now);
    });
}

/** Whether `q` may be sent at `now`, judged on its own. */
function ready(q: QueueItem, ctx: DueContext, now: number): boolean {
  const s = ctx.sessions.find((x) => x.id === q.sessionId);
  // The CLI view takes no chat messages (`sessions_send` refuses them).
  if (!s || s.status === "running" || ctx.running[`cli:${s.id}`]) return false;
  const mine = q.originDevice === null;
  if (now < q.runAfter + (mine ? 0 : GRACE_MS)) return false;
  // A chat from another device continues here: that needs the folder and a signed-in account.
  if (s.originDevice === null) return true;
  const path = ctx.projects.find((p) => p.id === s.projectId)?.path;
  const st = ctx.status[s.accountId];
  return !!path && st !== "unknown" && st?.signedIn === true;
}
