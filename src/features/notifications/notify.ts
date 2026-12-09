/**
 * Native notifications: which kinds are on (saved on this device only), the
 * "only when Nexum isn't in front" rule, and the one place that sends them.
 */
import * as api from "../../lib/api";
import type { UsageInfo } from "../../lib/api";

/** The kinds of notification, in the order the settings list them. */
export const KINDS = ["reply", "permission", "failure", "terminal", "queued"] as const;
export type Kind = (typeof KINDS)[number];

/** A switch per kind, plus the focus rule. */
export type Prefs = Record<Kind, boolean> & { onlyUnfocused: boolean };

const KEY = "nexum.notifications";
const DEFAULTS: Prefs = {
  reply: true,
  permission: true,
  failure: true,
  terminal: true,
  queued: true,
  onlyUnfocused: true,
};

/** The saved settings; anything missing or unreadable is on. */
export function loadPrefs(): Prefs {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Prefs>) };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Saves the settings on this device. */
export function savePrefs(p: Prefs): void {
  localStorage.setItem(KEY, JSON.stringify(p));
}

/** Whether a `kind` notification goes out, given the settings and whether Nexum has focus. */
export function shouldNotify(kind: Kind, p: Prefs, focused: boolean): boolean {
  return p[kind] && !(p.onlyUnfocused && focused);
}

/** Sends a `kind` notification if the settings allow it. Never throws. */
export function send(kind: Kind, title: string, body: string): void {
  if (!shouldNotify(kind, loadPrefs(), document.hasFocus())) return;
  void api.notify(title, body).catch(() => undefined);
}

/** A limit window that just reached 100%. */
export type Reached = { window: "fiveHour" | "sevenDay"; resetsAt: string | null };

/**
 * Windows of `usage` at 100% that `seen` hasn't reported yet for this account.
 * A window is keyed by its reset time, so the next window reports again.
 */
export function limitsReached(accountId: string, usage: UsageInfo, seen: Set<string>): Reached[] {
  const windows = [
    { window: "fiveHour" as const, pct: usage.five_hour_pct, resetsAt: usage.five_hour_resets_at },
    { window: "sevenDay" as const, pct: usage.seven_day_pct, resetsAt: usage.seven_day_resets_at },
  ];
  const out: Reached[] = [];
  for (const w of windows) {
    const key = `${accountId}:${w.window}:${w.resetsAt}`;
    // Below 100% forgets it, so a window with no reset time can report again.
    if ((w.pct ?? 0) < 100) {
      seen.delete(key);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ window: w.window, resetsAt: w.resetsAt });
  }
  return out;
}
