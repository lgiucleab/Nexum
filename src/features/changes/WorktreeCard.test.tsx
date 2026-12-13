/** Tests for the worktree card and its delete confirmation. */
import { act, fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Session } from "../../lib/api";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { WorktreeCard } = await import("./WorktreeCard");

const render = (ui: React.ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);
const session = (extra: Partial<Session>): Session => ({
  id: "s1",
  projectId: "p1",
  accountId: "a1",
  client: "claude",
  title: "t",
  model: null,
  mode: "chat",
  worktreePath: "/data/worktrees/x",
  branch: "nexum/sidebar-layout",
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
let deleted: string[] = [];

beforeEach(() => {
  deleted = [];
  useApp.setState({
    ...initialState,
    refreshGit: async () => {},
    deleteWorktree: async (id) => void deleted.push(id),
  });
});

test("delete worktree asks first and is disabled while the session runs", async () => {
  useApp.setState({ sessions: { p1: [session({ status: "running" })] } });
  const { unmount } = render(<WorktreeCard sessionId="s1" />);
  expect(screen.getByText("nexum/sidebar-layout")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Delete worktree…" })).toBeDisabled();
  unmount();
  useApp.setState({ sessions: { p1: [session({})] } });
  render(<WorktreeCard sessionId="s1" />);
  fireEvent.click(screen.getByRole("button", { name: "Delete worktree…" }));
  expect(deleted).toEqual([]); // only asked so far
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  expect(deleted).toEqual(["s1"]);
});

test("a session sharing the folder with an active one gets the warning card", () => {
  useApp.setState({
    sessions: {
      p1: [session({ worktreePath: null, branch: null }), session({ id: "s2", status: "running" })],
    },
  });
  render(<WorktreeCard sessionId="s1" />);
  expect(screen.getByText(/same files/)).toBeInTheDocument();
});

const clean = {
  branch: "nexum/sidebar-layout",
  upstream: null,
  ahead: 0,
  behind: 0,
  hasCommits: true,
  files: [],
  merging: null,
};

test("a committed worktree offers Open PR and Merge into the project's branch", () => {
  const openPr = vi.fn(async () => {});
  const mergeWorktree = vi.fn(async () => {});
  useApp.setState({
    sessions: { p1: [session({})] },
    git: { "s:s1": clean, "p:p1": { ...clean, branch: "main" } },
    openPr,
    mergeWorktree,
  });
  render(<WorktreeCard sessionId="s1" />);
  fireEvent.click(screen.getByRole("button", { name: "Open PR" }));
  fireEvent.click(screen.getByRole("button", { name: "Merge into main" }));
  expect(openPr).toHaveBeenCalledWith("s1");
  expect(mergeWorktree).toHaveBeenCalledWith("s1");
  // One landing action at a time, wherever it was started: both wait while the store runs one.
  act(() => useApp.setState({ landing: { s1: "pr" } }));
  expect(screen.getByRole("button", { name: "Opening…" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Merge into main" })).toBeDisabled();
});

test("uncommitted work disables both; an opened PR shows its link", () => {
  useApp.setState({
    sessions: { p1: [session({})] },
    git: {
      "s:s1": { ...clean, files: [{ path: "a", code: "M", staged: false, unstaged: true }] },
    },
    prUrls: { s1: "https://github.com/o/r/pull/7" },
  });
  render(<WorktreeCard sessionId="s1" />);
  expect(screen.getByRole("button", { name: "Merge into the project" })).toBeDisabled();
  // With a PR open, the card links to it instead of offering another.
  expect(screen.getByRole("button", { name: /PR open on GitHub/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Open PR" })).toBeNull();
});

test("merging waits while another chat works in the project folder", () => {
  useApp.setState({
    sessions: {
      p1: [session({}), session({ id: "s2", worktreePath: null, branch: null, status: "running" })],
    },
    git: { "s:s1": clean, "p:p1": { ...clean, branch: "main" } },
  });
  render(<WorktreeCard sessionId="s1" />);
  expect(screen.getByRole("button", { name: "Merge into main" })).toBeDisabled();
});
