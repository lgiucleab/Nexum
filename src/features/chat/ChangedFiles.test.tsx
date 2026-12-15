/** Tests for the changed-files card after a reply. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ChangedFiles } from "./ChangedFiles";
import type { Item } from "./transcript";

const file = (name: string, added: number, removed: number, created = false) => ({
  path: `/p/${name}`,
  name,
  added,
  removed,
  created,
});
const item: Extract<Item, { kind: "changes" }> = {
  kind: "changes",
  key: "1-changes",
  files: 5,
  added: 60,
  removed: 6,
  list: [
    file("callback.ts", 1, 1),
    file("redirect.test.ts", 42, 0, true),
    file("session.ts", 6, 3),
    file("routes.ts", 2, 2),
    file("README.md", 9, 0),
  ],
  diffs: [{ path: "/p/callback.ts", unified: "@@ -1,1 +1,1 @@\n-a\n+b" }],
};

test("lists three files, marks new ones, and shows the rest on demand", async () => {
  render(<ChangedFiles item={item} onOpenDiff={() => {}} />);
  expect(screen.getByText("Changed 5 files")).toBeInTheDocument();
  expect(screen.getByText("redirect.test.ts")).toHaveClass("text-green");
  expect(screen.getByText("A")).toBeInTheDocument();
  expect(screen.queryByText("routes.ts")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
  expect(screen.getByText("routes.ts")).toBeInTheDocument();
});

test("a file row and View changes open the diff", async () => {
  const onOpenDiff = vi.fn();
  render(<ChangedFiles item={item} onOpenDiff={onOpenDiff} />);
  await userEvent.click(screen.getByText("session.ts"));
  await userEvent.click(screen.getByRole("button", { name: /View changes/ }));
  expect(onOpenDiff).toHaveBeenCalledTimes(2);
});

test("Undo asks first, then reverses the reply's diffs", async () => {
  const onUndo = vi.fn(async () => {});
  render(<ChangedFiles item={item} onUndo={onUndo} />);
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(onUndo).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Undo changes" }));
  expect(onUndo).toHaveBeenCalledWith(item.diffs);
  expect(await screen.findByText("Undone")).toBeInTheDocument();
});

test("Undo says which file changed since and stays available", async () => {
  const onUndo = vi.fn(async () => {
    throw { code: "undo.changed", message: "session.ts" };
  });
  render(<ChangedFiles item={item} onUndo={onUndo} />);
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  await userEvent.click(screen.getByRole("button", { name: "Undo changes" }));
  expect(
    await screen.findByText("session.ts changed since this reply, so nothing was undone."),
  ).toBeInTheDocument();
  expect(screen.queryByText("Undone")).toBeNull();
});
