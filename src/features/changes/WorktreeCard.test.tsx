/** Tests for the worktree card and its delete confirmation. */
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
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
