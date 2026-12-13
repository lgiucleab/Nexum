/** Tests for the draft's worktree choice: pill, shared-folder warning, init notice. */
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { GitStatus, Session } from "../../lib/api";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { ChatView } = await import("./ChatView");

const render = (ui: React.ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);
const repo: GitStatus = {
  branch: "main",
  upstream: null,
  ahead: 0,
  behind: 0,
  hasCommits: true,
  merging: null,
  files: [],
};
const running: Session = {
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
  status: "running",
  createdAt: 1,
  effort: null,
  permissionMode: null,
  originDevice: null,
  handedTo: null,
  lastActivityAt: null,
};
const draft = <ChatView content={{ kind: "draft", projectId: "p1" }} compact={false} />;
let inits: string[] = [];

beforeEach(() => {
  inits = [];
  useApp.setState({
    ...initialState,
    activeProject: "p1",
    git: { "p:p1": repo },
    sessions: { p1: [running] },
    refreshGit: async () => {},
    initGit: async (id) => void inits.push(id),
  });
});

test("draft shows the worktree pill on by default when another session is active", () => {
  render(draft);
  expect(screen.getByRole("button", { name: /New worktree/ })).toHaveClass("text-primary");
  expect(screen.queryByText(/same files/)).toBeNull();
});

test("turning the worktree off while another session is active shows the warning", () => {
  render(draft);
  fireEvent.click(screen.getByRole("button", { name: /New worktree/ }));
  expect(useApp.getState().draft.useWorktree).toBe(false);
  expect(screen.getByRole("button", { name: /Same folder/ })).toBeInTheDocument();
  expect(screen.getByText(/same files/)).toBeInTheDocument();
});

test("not a repo shows the init notice and no pill", () => {
  useApp.setState({ git: { "p:p1": null } });
  render(draft);
  expect(screen.queryByRole("button", { name: /worktree|Same folder/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Initialize git" }));
  expect(inits).toEqual(["p1"]);
});

test("a repo without commits disables the pill", () => {
  useApp.setState({ git: { "p:p1": { ...repo, hasCommits: false } } });
  render(draft);
  expect(screen.getByRole("button", { name: /Same folder/ })).toBeDisabled();
});
