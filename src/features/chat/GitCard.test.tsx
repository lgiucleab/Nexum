/** Tests for the Git actions card at the top right of the chat. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { GitStatus, Session } from "../../lib/api";
import { setWidth } from "../../test/width";

const openInEditor = vi.fn<(target: object, editor: string) => Promise<void>>();
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<object>()),
  listEditors: async () => [{ id: "cursor", name: "Cursor" }],
  openInEditor: (target: object, editor: string) => openInEditor(target, editor),
}));
vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState } = await import("../../stores/app");
const { forgetEditors } = await import("../sidebar/OpenInEditor");
const { GitCard } = await import("./GitCard");

const original = window.matchMedia;
const session = (extra: Partial<Session> = {}): Session => ({
  id: "s1",
  projectId: "p1",
  accountId: "a1",
  client: "claude",
  title: "t",
  model: null,
  mode: "chat",
  worktreePath: null,
  branch: null,
  cliSessionId: null,
  status: "stopped",
  createdAt: 1,
  effort: null,
  permissionMode: null,
  originDevice: null,
  handedTo: null,
  lastActivityAt: null,
  ...extra,
});
const status = (extra: Partial<GitStatus> = {}): GitStatus => ({
  branch: "main",
  upstream: null,
  ahead: 0,
  behind: 0,
  hasCommits: true,
  files: [],
  merging: null,
  ...extra,
});
/** A diff event adding two lines and removing one. */
const diff = {
  at: 1,
  event: { type: "diff", path: "a.ts", unified: "--- a\n+++ b\n@@\n+x\n+y\n-z\n" },
};

beforeEach(() => {
  useApp.setState({ ...initialState, refreshGit: async () => {} });
  forgetEditors();
  localStorage.clear();
  openInEditor.mockReset();
  openInEditor.mockResolvedValue(undefined);
  setWidth(1400);
});
afterEach(() => {
  window.matchMedia = original;
});

test("shows open in editor, branch and uncommitted counts for a main-checkout session", async () => {
  useApp.setState({
    sessions: { p1: [session()] },
    git: { "p:p1": status({ branch: "dev" }) },
    counts: { p1: { added: 42, removed: 7, untracked: 0 } },
  });
  render(<GitCard sessionId="s1" compact={false} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open in Cursor" }));
  await waitFor(() => expect(openInEditor).toHaveBeenCalledWith({ projectId: "p1" }, "cursor"));
  expect(screen.getByText("dev")).toBeInTheDocument();
  expect(screen.getByText("Uncommitted changes")).toBeInTheDocument();
  expect(screen.getByText("+42")).toHaveClass("text-green");
  expect(screen.getByText("−7")).toHaveClass("text-red");
  expect(screen.queryByRole("button", { name: "Open pull request" })).toBeNull();
});

test("worktree session shows Changes vs base and Open pull request", async () => {
  const openPr = vi.fn(async () => {});
  useApp.setState({
    sessions: { p1: [session({ worktreePath: "/w", branch: "nexum/fix" })] },
    git: { "p:p1": status(), "s:s1": status({ branch: "nexum/fix" }) },
    events: { s1: [diff] } as never,
    openPr,
  });
  render(<GitCard sessionId="s1" compact={false} />);
  expect(screen.getByText("nexum/fix")).toBeInTheDocument();
  expect(screen.getByText("Changes vs main")).toBeInTheDocument();
  expect(screen.getByText("+2")).toBeInTheDocument();
  expect(screen.getByText("−1")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open pull request" }));
  expect(openPr).toHaveBeenCalledWith("s1");
});

test("no changes reads No changes", () => {
  useApp.setState({
    sessions: { p1: [session()] },
    git: { "p:p1": status() },
    counts: { p1: { added: 0, removed: 0, untracked: 0 } },
  });
  render(<GitCard sessionId="s1" compact={false} />);
  expect(screen.getByText("No changes")).toBeInTheDocument();
  expect(screen.queryByText("Uncommitted changes")).toBeNull();
});

test("hidden when the project is not a git repository", () => {
  useApp.setState({ sessions: { p1: [session()] }, git: { "p:p1": null } });
  const { container } = render(<GitCard sessionId="s1" compact={false} />);
  expect(container).toBeEmptyDOMElement();
});

test("below the tablet breakpoint it collapses to an icon button that opens the same card", async () => {
  setWidth(800);
  useApp.setState({
    sessions: { p1: [session()] },
    git: { "p:p1": status({ branch: "dev" }) },
    counts: { p1: { added: 1, removed: 0, untracked: 0 } },
  });
  render(<GitCard sessionId="s1" compact={false} />);
  expect(screen.queryByText("Uncommitted changes")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Git actions" }));
  expect(await screen.findByText("Uncommitted changes")).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Open in Cursor" })).toBeInTheDocument();
});

test("counts still loading or unreadable show no summary, not No changes", () => {
  useApp.setState({ sessions: { p1: [session()] }, git: { "p:p1": status() }, counts: {} });
  const { unmount } = render(<GitCard sessionId="s1" compact={false} />);
  expect(screen.queryByText("No changes")).toBeNull();
  unmount();
  useApp.setState({ counts: { p1: null } });
  render(<GitCard sessionId="s1" compact={false} />);
  expect(screen.queryByText("No changes")).toBeNull();
});

test("a worktree session opens its worktree in the editor and reads its status on mount", async () => {
  const refreshGit = vi.fn(async () => {});
  useApp.setState({
    sessions: { p1: [session({ worktreePath: "/w", branch: "nexum/fix" })] },
    git: { "p:p1": status() },
    refreshGit,
  });
  render(<GitCard sessionId="s1" compact={false} />);
  expect(refreshGit).toHaveBeenCalledWith({ sessionId: "s1" });
  fireEvent.click(await screen.findByRole("button", { name: "Open in Cursor" }));
  await waitFor(() => expect(openInEditor).toHaveBeenCalledWith({ sessionId: "s1" }, "cursor"));
});

test("a failed pull request shows git's message in the card", () => {
  useApp.setState({
    sessions: { p1: [session({ worktreePath: "/w", branch: "nexum/fix" })] },
    git: { "p:p1": status(), "s:s1": status({ branch: "nexum/fix" }) },
    gitOutput: { "s:s1": { code: "git.failed", message: "gh: not logged in" } },
  });
  render(<GitCard sessionId="s1" compact={false} />);
  expect(screen.getByText("gh: not logged in")).toBeInTheDocument();
});

test("a worktree with uncommitted files never reads No changes", () => {
  useApp.setState({
    sessions: { p1: [session({ worktreePath: "/w", branch: "nexum/fix" })] },
    git: {
      "p:p1": status(),
      "s:s1": status({ files: [{ path: "a", code: "M", staged: false, unstaged: true }] }),
    },
  });
  render(<GitCard sessionId="s1" compact={false} />);
  expect(screen.queryByText("No changes")).toBeNull();
  expect(screen.getByText("Changes vs main")).toBeInTheDocument();
});
