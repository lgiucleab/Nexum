/** Tests for the split-grid layout helpers. */
import { expect, test } from "vitest";
import { parseLayout, place, resize, toStored, type ProjectLayout } from "./layout";

const s = (id: string, view: "chat" | "cli" = "chat") => ({ kind: "session" as const, id, view });
const known = { sessions: new Set(["s1", "s2"]), commands: new Set(["c1"]) };

test("placing_moves_instead_of_duplicating", () => {
  const l: ProjectLayout = { kind: "grid", panes: [s("s1"), null, s("s2"), null], focus: 0 };
  const next = place(l, 3, s("s1", "cli"));
  expect(next.panes).toEqual([null, null, s("s2"), s("s1", "cli")]);
  // Terminals and commands move too; drafts of one project are one draft.
  const t = place({ ...l, panes: [{ kind: "terminal", id: "t" }, null, null, null] }, 1, {
    kind: "terminal",
    id: "t",
  });
  expect(t.panes).toEqual([null, { kind: "terminal", id: "t" }, null, null]);
  expect(l.panes[0]).toEqual(s("s1")); // the input is not mutated
});

test("resize keeps panes in order and clamps focus", () => {
  const l: ProjectLayout = { kind: "grid", panes: [s("s1"), null, s("s2"), null], focus: 3 };
  expect(resize(l, "two")).toEqual({ kind: "two", panes: [s("s1"), null], focus: 1 });
  expect(resize(resize(l, "single"), "grid")).toEqual({
    kind: "grid",
    panes: [s("s1"), null, null, null],
    focus: 0,
  });
});

test("stale_layout_entries_become_empty_panes", () => {
  const empty = { kind: "single", panes: [null], focus: 0 };
  expect(parseLayout(null, known)).toEqual(empty);
  expect(parseLayout({ projectId: "p", kind: "weird", panes: [] }, known)).toEqual(empty);
  expect(parseLayout({ projectId: "p", kind: "two", panes: "nope" }, known)).toEqual({
    kind: "two",
    panes: [null, null],
    focus: 0,
  });
  const raw = {
    projectId: "p",
    kind: "grid",
    panes: [
      { kind: "session", id: "gone", view: "chat" },
      { kind: "command", id: "deleted" },
      { kind: "session", id: "s2", view: "chat" },
      { kind: "command", id: "c1" },
      { kind: "session", id: "s1", view: "chat" }, // one too many: dropped
    ],
  };
  expect(parseLayout(raw, known).panes).toEqual([
    null,
    null,
    s("s2"),
    { kind: "command", id: "c1" },
  ]);
  expect(
    parseLayout({ projectId: "p", kind: "two", panes: [42, { kind: "draft" }] }, known).panes,
  ).toEqual([null, null]);
});

test("toStored saves cli as chat and drops terminals", () => {
  const l: ProjectLayout = {
    kind: "grid",
    panes: [s("s1", "cli"), { kind: "terminal", id: "t" }, { kind: "draft", projectId: "p" }, null],
    focus: 2,
  };
  expect(toStored(l)).toEqual({
    kind: "grid",
    panes: [s("s1"), null, { kind: "draft", projectId: "p" }, null],
  });
});

test("a pane stored with the removed ide view opens as chat", () => {
  const raw = {
    projectId: "p",
    kind: "single",
    panes: [{ kind: "session", id: "s1", view: "ide" }],
  };
  expect(parseLayout(raw, known).panes).toEqual([{ kind: "session", id: "s1", view: "chat" }]);
});
