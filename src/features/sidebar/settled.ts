/**
 * What a session card shows in its state slot, and when a session folds into
 * a project's "Settled" row. Both use the same 24-hour threshold.
 */
import { useEffect, useState } from "react";
import type { Session } from "../../lib/api";
import type { sessionLine } from "../chat/transcript";

/** "Done" and "Settled" both turn into an age after this long. */
export const DAY_MS = 86_400_000;

/** The card's state slot, in priority order. */
export type CardState =
  { kind: "approval" } | { kind: "running" } | { kind: "done" } | { kind: "age"; ms: number };

/**
 * Picks the state slot: an open permission question, then running, then
 * "done" (last turn ended within 24 h), else the age of the last activity.
 * Stopped and failed sessions count as idle.
 */
export function cardState(
  s: Session,
  line: ReturnType<typeof sessionLine>,
  lastTurnEndedAt: number | null,
  now: number,
): CardState {
  if (line?.kind === "needs") return { kind: "approval" };
  if (s.status === "running") return { kind: "running" };
  if (lastTurnEndedAt !== null && now - lastTurnEndedAt < DAY_MS) return { kind: "done" };
  return { kind: "age", ms: Math.max(0, now - (s.lastActivityAt ?? s.createdAt)) };
}

/** True when the session is idle, has no open question and its last activity is over 24 h old. */
export function isSettled(s: Session, open: boolean, now: number): boolean {
  return !open && s.status !== "running" && now - (s.lastActivityAt ?? s.createdAt) > DAY_MS;
}

/** A compact age: the count `n` of whole minutes, hours or days, or "now" under a minute. */
export function formatAge(ms: number): { unit: "now" | "m" | "h" | "d"; n: number } {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return { unit: "now", n: 0 };
  if (m < 60) return { unit: "m", n: m };
  const h = Math.floor(m / 60);
  return h < 24 ? { unit: "h", n: h } : { unit: "d", n: Math.floor(h / 24) };
}

/** The current time in Unix ms, refreshed every minute so ages and folds stay current. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}
