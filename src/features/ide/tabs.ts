/**
 * The IDE view's editor tabs as plain data: each open file's text, the text
 * last read from or saved to disk (`base`), and the agent's version when it
 * changed a file that has unsaved edits (`conflict`).
 */

/** One open file. Dirty when `text !== base`. */
export type Tab = { path: string; text: string; base: string; conflict: string | null };
/** A session's open files and the one on screen. */
export type Tabs = { list: Tab[]; active: string | null };

/** Opens `path` with its disk text, or switches to it if it's open. */
export function openTab(t: Tabs, path: string, text: string): Tabs {
  if (t.list.some((x) => x.path === path)) return { ...t, active: path };
  return { list: [...t.list, { path, text, base: text, conflict: null }], active: path };
}

/** Closes `path`; the tab next to it becomes active. */
export function closeTab(t: Tabs, path: string): Tabs {
  const i = t.list.findIndex((x) => x.path === path);
  const list = t.list.filter((x) => x.path !== path);
  const active = t.active === path ? (list[Math.min(i, list.length - 1)]?.path ?? null) : t.active;
  return { list, active };
}

/** Whether `path` is `root` or inside the folder `root`. */
const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** `from` (a file or a folder) was renamed to `to`: its open tabs follow. */
export function movePath(t: Tabs, from: string, to: string): Tabs {
  const move = (p: string) => (under(p, from) ? to + p.slice(from.length) : p);
  return {
    list: t.list.map((x) => ({ ...x, path: move(x.path) })),
    active: t.active && move(t.active),
  };
}

/** `path` (a file or a folder) went to the Trash: its tabs close. */
export const dropPath = (t: Tabs, path: string) =>
  t.list.filter((x) => under(x.path, path)).reduce((acc, x) => closeTab(acc, x.path), t);

/** Changes one tab. */
function update(t: Tabs, path: string, change: (x: Tab) => Tab): Tabs {
  return { ...t, list: t.list.map((x) => (x.path === path ? change(x) : x)) };
}

/** The user typed in `path`. */
export const edit = (t: Tabs, path: string, text: string) =>
  update(t, path, (x) => ({ ...x, text }));

/** `text` was saved to disk; any agent version it overwrote is dropped. */
export const saved = (t: Tabs, path: string, text: string) =>
  update(t, path, (x) => ({ ...x, base: text, conflict: null }));

/** Takes the agent's version of a conflicted tab, dropping the user's edits. */
export const loadTheirs = (t: Tabs, path: string) =>
  update(t, path, (x) =>
    x.conflict === null ? x : { ...x, text: x.conflict, base: x.conflict, conflict: null },
  );

/** Keeps the user's edits; the next save overwrites the agent's version. Its
 * text becomes the base, so the same version isn't reported again. */
export const keepMine = (t: Tabs, path: string) =>
  update(t, path, (x) => ({ ...x, base: x.conflict ?? x.base, conflict: null }));

/**
 * Applies fresh disk texts: a clean tab whose file changed reloads; a dirty
 * one keeps the user's text and records the disk text as a conflict. Returns
 * `t` itself when nothing changed.
 */
export function sync(t: Tabs, disk: Record<string, string>): Tabs {
  let changed = false;
  const list = t.list.map((x) => {
    const now = disk[x.path];
    if (now === undefined || now === x.base || now === x.conflict) return x;
    changed = true;
    return x.text === x.base
      ? { ...x, text: now, base: now, conflict: null }
      : { ...x, conflict: now };
  });
  return changed ? { ...t, list } : t;
}
