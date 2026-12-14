/**
 * The right panel's tabs: each project keeps an ordered list (a menu, an
 * item, a browser page or a file preview) and its active tab. A Side chat tab
 * has no session of its own: it shows the focused chat's side chat. A
 * Background tasks tab lists every project's off-screen work. Pure helpers;
 * the app store owns the state and saves it in localStorage.
 */
import type { GitTarget } from "../lib/api";

/** A menu item that can fill a tab. */
export type ItemKind =
  "changes" | "browser" | "files" | "terminal" | "agent" | "sidechat" | "tasks";

/** One tab. A browser tab keeps its page's address (null: the newest the terminals printed). */
export type PanelTab =
  | {
      id: string;
      kind: "menu" | "changes" | "files" | "terminal" | "agent" | "sidechat" | "tasks";
    }
  | { id: string; kind: "browser"; url: string | null; title?: string | null }
  | { id: string; kind: "preview"; target: GitTarget; path: string };

/** A project's tabs, left to right, and which one shows. */
export type ProjectTabs = { tabs: PanelTab[]; active: string };

/** What a project without tabs of its own starts with: Changes, as the panel always did. */
export const DEFAULT_TABS: ProjectTabs = {
  tabs: [{ id: "first", kind: "changes" }],
  active: "first",
};

const KINDS = [
  "menu",
  "changes",
  "files",
  "terminal",
  "agent",
  "sidechat",
  "tasks",
  "browser",
  "preview",
];

/** A fresh tab of `kind` (a browser one starts on the newest address). */
export function newTab(kind: ItemKind | "menu"): PanelTab {
  const id = crypto.randomUUID();
  return kind === "browser" ? { id, kind, url: null } : { id, kind };
}

/** Shows `tab`: in place of the active tab when that is a menu, else as a new tab at the end. */
export function fill(p: ProjectTabs, tab: PanelTab): ProjectTabs {
  const onMenu = p.tabs.some((t) => t.id === p.active && t.kind === "menu");
  const tabs = onMenu ? p.tabs.map((t) => (t.id === p.active ? tab : t)) : [...p.tabs, tab];
  return { tabs, active: tab.id };
}

/** The + button: a new menu tab at the end, shown. */
export function addMenu(p: ProjectTabs): ProjectTabs {
  const tab = newTab("menu");
  return { tabs: [...p.tabs, tab], active: tab.id };
}

/** Closes tab `id`; the active one moves right, else left; the last one leaves a menu tab. */
export function close(p: ProjectTabs, id: string): ProjectTabs {
  const i = p.tabs.findIndex((t) => t.id === id);
  const tabs = p.tabs.filter((t) => t.id !== id);
  if (tabs.length === 0) return addMenu({ tabs, active: "" });
  if (p.active !== id) return { tabs, active: p.active };
  return { tabs, active: tabs[Math.min(i, tabs.length - 1)].id };
}

/** Changes tab `id` with `patch` (a browser tab's address or title). */
export function update(p: ProjectTabs, id: string, patch: Partial<PanelTab>): ProjectTabs {
  return { ...p, tabs: p.tabs.map((t) => (t.id === id ? ({ ...t, ...patch } as PanelTab) : t)) };
}

/** Whether `p` looks like tabs this file saved: known kinds, and an active tab among them. */
function valid(p: unknown): p is ProjectTabs {
  const x = p as ProjectTabs | null;
  return (
    Array.isArray(x?.tabs) &&
    x.tabs.every((t) => typeof t?.id === "string" && KINDS.includes(t.kind)) &&
    x.tabs.some((t) => t.id === x.active)
  );
}

/** Saved tabs by project id, read from `raw` (localStorage); anything broken is dropped. */
export function parseTabs(raw: string | null): Record<string, ProjectTabs> {
  try {
    const all = JSON.parse(raw ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(all ?? {}).filter(([, p]) => valid(p))) as Record<
      string,
      ProjectTabs
    >;
  } catch {
    return {};
  }
}
