/** Tests for the IDE view's editor tabs: open, edit, save, and the agent's changes. */
import { expect, test } from "vitest";
import {
  closeTab,
  dropPath,
  edit,
  keepMine,
  movePath,
  openTab,
  saved,
  sync,
  type Tabs,
} from "./tabs";

const empty: Tabs = { list: [], active: null };

test("opening a tab twice keeps one; closing picks a neighbour", () => {
  let t = openTab(empty, "a.ts", "A");
  t = openTab(t, "b.ts", "B");
  t = openTab(t, "a.ts", "ignored");
  expect(t.list.map((x) => x.path)).toEqual(["a.ts", "b.ts"]);
  expect(t.active).toBe("a.ts");
  expect(t.list[0].text).toBe("A");
  t = closeTab(t, "a.ts");
  expect(t.active).toBe("b.ts");
});

test("an edit makes a tab dirty until it is saved", () => {
  let t = edit(openTab(empty, "a.ts", "A"), "a.ts", "A2");
  expect(t.list[0]).toMatchObject({ text: "A2", base: "A" });
  t = saved(t, "a.ts", "A2");
  expect(t.list[0]).toMatchObject({ text: "A2", base: "A2" });
});

test("the agent's change reloads a clean tab, and stops at a dirty one", () => {
  let t = openTab(openTab(empty, "a.ts", "A"), "b.ts", "B");
  t = edit(t, "b.ts", "mine");
  t = sync(t, { "a.ts": "A-agent", "b.ts": "B-agent" });
  expect(t.list[0]).toMatchObject({ text: "A-agent", base: "A-agent", conflict: null });
  expect(t.list[1]).toMatchObject({ text: "mine", base: "B", conflict: "B-agent" });
  // Unchanged disk text leaves everything as it is.
  expect(sync(t, { "a.ts": "A-agent" })).toBe(t);
});

test("keeping my edits sticks: the same agent version doesn't ask again", () => {
  let t = edit(openTab(empty, "a.ts", "A"), "a.ts", "mine");
  t = keepMine(sync(t, { "a.ts": "theirs" }), "a.ts");
  expect(t.list[0]).toMatchObject({ text: "mine", conflict: null });
  expect(sync(t, { "a.ts": "theirs" })).toBe(t);
});

test("renaming a file or a folder moves its open tabs, edits and all", () => {
  let t = openTab(openTab(empty, "src/a.ts", "A"), "src/ab.ts", "B");
  t = edit(t, "src/a.ts", "A2");
  const moved = movePath(t, "src/a.ts", "lib/a.ts");
  expect(moved.list.map((x) => x.path)).toEqual(["lib/a.ts", "src/ab.ts"]);
  expect(moved.list[0].text).toBe("A2");
  const folder = movePath(t, "src", "app");
  expect(folder.list.map((x) => x.path)).toEqual(["app/a.ts", "app/ab.ts"]);
  expect(folder.active).toBe("app/ab.ts");
});

test("trashing a folder closes the tabs inside it only", () => {
  let t = openTab(openTab(openTab(empty, "src/a.ts", "A"), "srcx.ts", "X"), "src/b.ts", "B");
  t = dropPath(t, "src");
  expect(t.list.map((x) => x.path)).toEqual(["srcx.ts"]);
  expect(t.active).toBe("srcx.ts");
});
