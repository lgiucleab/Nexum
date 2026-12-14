/** Tests for the sidebar's chat layout. */
import { expect, test } from "vitest";
import type { Session } from "../../lib/api";
import { arrange } from "./arrange";

/** A chat with just the fields the layout reads. */
const chat = (id: string, extra: Partial<Session> = {}) => ({ id, title: id, ...extra }) as Session;
const ids = (rows: { session: Session; depth: number }[]) =>
  rows.map((r) => `${r.session.id}@${r.depth}`);
const never = () => false;

test("pinned chats come first, nested chats sit under their parent", () => {
  const a = arrange(
    [
      chat("a"),
      chat("b", { pinned: true }),
      chat("c", { nestParentId: "a" }),
      chat("d", { nestParentId: "c" }),
    ],
    [],
    false,
    never,
  );
  expect(ids(a.rows)).toEqual(["b@0", "a@0", "c@1", "d@2"]);
});

test("sections group their chats; an unknown section counts as none", () => {
  const sec = { id: "s1", projectId: "p", name: "Bugs", position: 0, createdAt: 0 };
  const a = arrange(
    [chat("a", { sectionId: "s1" }), chat("b", { sectionId: "gone" })],
    [sec],
    false,
    never,
  );
  expect(ids(a.rows)).toEqual(["b@0"]);
  expect(ids(a.groups[0].rows)).toEqual(["a@0"]);
});

test("archived chats leave the list for their fold; pinned and unread never settle", () => {
  const a = arrange(
    [
      chat("a", { archivedAt: 1 }),
      chat("b"),
      chat("c", { pinned: true }),
      chat("d", { unread: true }),
    ],
    [],
    false,
    () => true,
  );
  expect(ids(a.archived)).toEqual(["a@0"]);
  expect(ids(a.settled)).toEqual(["b@0"]);
  expect(ids(a.rows)).toEqual(["c@0", "d@0"]);
});

test("a nesting loop from two devices shows each chat once", () => {
  const a = arrange(
    [chat("a", { nestParentId: "b" }), chat("b", { nestParentId: "a" }), chat("c")],
    [],
    false,
    never,
  );
  expect(ids(a.rows)).toEqual(["a@0", "b@1", "c@0"]);
});

test("a search lists every match flat, archived ones too", () => {
  const a = arrange(
    [chat("a", { archivedAt: 1 }), chat("b", { nestParentId: "a" })],
    [],
    true,
    never,
  );
  expect(ids(a.rows)).toEqual(["a@0", "b@0"]);
});
