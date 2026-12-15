/**
 * Split-grid layouts: which session, draft, terminal or command each pane of
 * a project shows. Pure helpers; the app store owns the state and saves it.
 */
import type { StoredLayout } from "../lib/api";

/** What one pane shows; null is an empty pane. */
export type PaneContent =
  | { kind: "session"; id: string; view: "chat" | "cli" }
  | { kind: "draft"; projectId: string }
  | { kind: "terminal"; id: string }
  | { kind: "command"; id: string }
  | null;

export type LayoutKind = "single" | "two" | "three" | "grid";

/** A project's grid and which pane has the focus. */
export type ProjectLayout = { kind: LayoutKind; panes: PaneContent[]; focus: number };

export const PANE_COUNT: Record<LayoutKind, number> = { single: 1, two: 2, three: 3, grid: 4 };

/** One pane, the single layout every project starts with. */
export const EMPTY_LAYOUT: ProjectLayout = { kind: "single", panes: [null], focus: 0 };

/** Whether two contents are the same thing (a session in either view counts once). */
export function sameThing(a: PaneContent, b: PaneContent): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "draft") return a.projectId === (b as typeof a).projectId;
  return a.id === (b as { id: string }).id;
}

/** Puts `content` in pane `index`; if the same session/terminal/command is in another pane, that pane empties. */
export function place(l: ProjectLayout, index: number, content: PaneContent): ProjectLayout {
  const panes = l.panes.map((p, i) => (i === index ? content : sameThing(p, content) ? null : p));
  return { ...l, panes };
}

/** Changes the layout kind, keeping panes in order; extra panes drop off, missing ones are null; focus is clamped. */
export function resize(l: ProjectLayout, kind: LayoutKind): ProjectLayout {
  const n = PANE_COUNT[kind];
  const panes = Array.from({ length: n }, (_, i) => l.panes[i] ?? null);
  return { kind, panes, focus: Math.min(l.focus, n - 1) };
}

/** The layout kind for 1–4 panes. */
const KIND_BY_COUNT: LayoutKind[] = ["single", "single", "two", "three", "grid"];

/** `panes` without empty ones, as the layout that fits them (one empty pane when none), focused on `focused`. */
function fit(panes: PaneContent[], focused: PaneContent): ProjectLayout {
  const kept: PaneContent[] = panes.filter((p) => p !== null);
  if (kept.length === 0) return EMPTY_LAYOUT;
  return {
    kind: KIND_BY_COUNT[kept.length],
    panes: kept,
    focus: Math.max(0, kept.indexOf(focused)),
  };
}

/**
 * Drops `content` on pane `index`: an empty pane or a new-chat draft takes it;
 * otherwise the area splits, putting it before or `after` that pane, up to a
 * 2 × 2 grid, where it replaces the pane. The same chat elsewhere moves here.
 */
export function dropInto(
  l: ProjectLayout,
  index: number,
  content: PaneContent,
  after: boolean,
): ProjectLayout {
  const target = l.panes[index];
  if (sameThing(target, content)) return { ...l, focus: index };
  if (target === null || target?.kind === "draft" || l.panes.length >= 4) {
    const panes = l.panes.map((p, i) => (i === index ? content : p));
    return fit(
      panes.filter((p, i) => i === index || !sameThing(p, content)),
      content,
    );
  }
  const rest = l.panes.filter((p) => !sameThing(p, content));
  const at = rest.indexOf(target) + (after ? 1 : 0);
  return fit([...rest.slice(0, at), content, ...rest.slice(at)], content);
}

/** Closes pane `index`; the others close up. Closing the last one leaves an empty pane. */
export function closePane(l: ProjectLayout, index: number): ProjectLayout {
  const panes = l.panes.filter((_, i) => i !== index);
  const focused = l.focus === index ? panes[Math.min(index, panes.length - 1)] : l.panes[l.focus];
  return fit(panes, focused ?? null);
}

/** One stored pane, or null when it is broken or points at something gone. */
function parsePane(
  raw: unknown,
  projectId: string,
  known: { sessions: Set<string>; commands: Set<string> },
): PaneContent {
  if (typeof raw !== "object" || raw === null) return null;
  const p = raw as Record<string, unknown>;
  if (p.kind === "session" && typeof p.id === "string" && known.sessions.has(p.id))
    return { kind: "session", id: p.id, view: "chat" };
  if (p.kind === "command" && typeof p.id === "string" && known.commands.has(p.id))
    return { kind: "command", id: p.id };
  if (p.kind === "draft" && p.projectId === projectId) return { kind: "draft", projectId };
  return null;
}

/** Parses a stored layout; unknown, broken or stale entries (ids not in `known`) become null. Never throws. */
export function parseLayout(
  raw: StoredLayout | null,
  known: { sessions: Set<string>; commands: Set<string> },
): ProjectLayout {
  if (!raw || !(raw.kind in PANE_COUNT)) return EMPTY_LAYOUT;
  const kind = raw.kind as LayoutKind;
  const stored = Array.isArray(raw.panes) ? (raw.panes as unknown[]) : [];
  const panes = Array.from({ length: PANE_COUNT[kind] }, (_, i) =>
    parsePane(stored[i], raw.projectId, known),
  );
  return { kind, panes, focus: 0 };
}

/** What is saved: CLI views are saved as chat and terminals as null (neither survives a restart). */
export function toStored(l: ProjectLayout): { kind: LayoutKind; panes: PaneContent[] } {
  const panes = l.panes.map((p): PaneContent => {
    if (p?.kind === "terminal") return null;
    if (p?.kind === "session") return { ...p, view: "chat" };
    return p;
  });
  return { kind: l.kind, panes };
}
