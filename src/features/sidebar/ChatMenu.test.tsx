/** Tests for the chat right-click menu: its items, its letter keys and the delete question. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
const { useApp, initialState } = await import("../../stores/app");
const { ChatMenu } = await import("./ChatMenu");
const { account, project, session } = await import("../panes/testing");
const { default: en } = await import("../../i18n/en.json");

const updateSession = vi.fn(async () => {});
const deleteSession = vi.fn(async () => {});

beforeEach(() => {
  updateSession.mockClear();
  deleteSession.mockClear();
  useApp.setState({
    ...initialState,
    projects: [project],
    accounts: [account],
    sessions: { p1: [session("s1", { worktreePath: "/w" })] },
    updateSession,
    deleteSession,
  });
});

/** Renders the menu around a row and opens it with a right-click. */
function openMenu(extra = {}) {
  const s = session("s1", { worktreePath: "/w", ...extra });
  render(
    <ChatMenu session={s}>
      <button type="button">{s.title}</button>
    </ChatMenu>,
  );
  fireEvent.contextMenu(screen.getByRole("button", { name: s.title }));
  return screen.getByRole("menu");
}

test("lists every item, Open PR only for a chat with a worktree", () => {
  openMenu();
  for (const name of [
    en.chatMenu.openPr,
    en.chatMenu.pin,
    en.chatMenu.markUnread,
    en.chatMenu.rename,
    en.chatMenu.fork,
    en.chatMenu.keepAwake,
    en.chatMenu.archive,
    en.chatMenu.delete,
  ])
    expect(screen.getByRole("menuitem", { name: new RegExp(name) })).toBeInTheDocument();
  for (const name of [en.chatMenu.openIn, en.chatMenu.moveToSection, en.chatMenu.nestUnder])
    expect(screen.getByRole("menuitem", { name })).toBeInTheDocument();
});

test("P pins the chat and closes the menu", () => {
  const menu = openMenu();
  fireEvent.keyDown(menu, { key: "p" });
  expect(updateSession).toHaveBeenCalledWith("s1", { pinned: true });
  expect(screen.queryByRole("menu")).toBeNull();
});

test("a pinned chat offers Unpin", () => {
  openMenu({ pinned: true });
  fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(en.chatMenu.unpin) }));
  expect(updateSession).toHaveBeenCalledWith("s1", { pinned: false });
});

test("⌫ asks before deleting, and can remove the worktree too", async () => {
  const menu = openMenu();
  fireEvent.keyDown(menu, { key: "Backspace" });
  expect(deleteSession).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("checkbox", { name: en.chatMenu.removeWorktree }));
  fireEvent.click(screen.getByRole("button", { name: en.common.delete }));
  expect(deleteSession).toHaveBeenCalledWith("s1", true);
});
