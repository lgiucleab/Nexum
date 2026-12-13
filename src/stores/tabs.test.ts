/** Tests for the right panel's tab helpers: fill, add, close, and reading stored tabs. */
import { expect, test } from "vitest";
import { addMenu, close, DEFAULT_TABS, fill, parseTabs, type ProjectTabs } from "./tabs";

/** The kinds in order, and the active one's kind. */
const kinds = (p: ProjectTabs) => p.tabs.map((t) => t.kind);
const activeKind = (p: ProjectTabs) => p.tabs.find((t) => t.id === p.active)?.kind;

test("+ adds a menu tab, and opening an item from it fills that tab", () => {
  const added = addMenu(DEFAULT_TABS);
  expect(kinds(added)).toEqual(["changes", "menu"]);
  expect(activeKind(added)).toBe("menu");
  const filled = fill(added, { id: "x", kind: "files" });
  expect(kinds(filled)).toEqual(["changes", "files"]);
  expect(filled.active).toBe("x");
  // From a tab that isn't the menu, an item opens in a new tab at the end.
  const more = fill(filled, { id: "y", kind: "agent" });
  expect(kinds(more)).toEqual(["changes", "files", "agent"]);
  expect(more.active).toBe("y");
});

test("closing moves the active tab to its neighbour; the last one leaves a menu tab", () => {
  const p: ProjectTabs = {
    tabs: [
      { id: "a", kind: "changes" },
      { id: "b", kind: "files" },
      { id: "c", kind: "agent" },
    ],
    active: "b",
  };
  // The one to its right, else the one to its left.
  expect(close(p, "b").active).toBe("c");
  expect(close({ ...p, active: "c" }, "c").active).toBe("b");
  // An inactive tab closes without moving the active one.
  expect(close(p, "a")).toMatchObject({ active: "b" });
  expect(kinds(close(p, "a"))).toEqual(["files", "agent"]);
  const last = close({ tabs: [{ id: "a", kind: "changes" }], active: "a" }, "a");
  expect(kinds(last)).toEqual(["menu"]);
  expect(last.active).toBe(last.tabs[0].id);
});

test("stored tabs are read back; broken entries are dropped", () => {
  const good: ProjectTabs = {
    tabs: [
      { id: "a", kind: "browser", url: "http://localhost:5173/" },
      { id: "b", kind: "preview", target: { projectId: "p1" }, path: "src/a.ts" },
    ],
    active: "b",
  };
  const raw = JSON.stringify({
    p1: good,
    p2: { tabs: [], active: "x" },
    p3: { tabs: [{ id: "a", kind: "nope" }], active: "a" },
    p4: { tabs: [{ id: "a", kind: "files" }], active: "missing" },
  });
  expect(parseTabs(raw)).toEqual({ p1: good });
  expect(parseTabs("not json")).toEqual({});
  expect(parseTabs(null)).toEqual({});
});

test("a Side chat tab is saved and read back like the others", () => {
  const p: ProjectTabs = { tabs: [{ id: "s", kind: "sidechat" }], active: "s" };
  expect(parseTabs(JSON.stringify({ p1: p }))).toEqual({ p1: p });
  expect(fill(DEFAULT_TABS, { id: "x", kind: "sidechat" }).active).toBe("x");
});

test("a Background tasks tab is saved and read back", () => {
  const p: ProjectTabs = { tabs: [{ id: "b", kind: "tasks" }], active: "b" };
  expect(parseTabs(JSON.stringify({ p1: p }))).toEqual({ p1: p });
});
