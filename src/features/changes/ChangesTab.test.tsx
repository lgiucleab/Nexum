/** Tests for the Changes tab: init offer, commit, Write with Claude, file rows. */
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { GitStatus, Session } from "../../lib/api";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { ChangesTab } = await import("./ChangesTab");
const { ChangedFiles } = await import("./ChangedFiles");

const render = (ui: React.ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);
const status = (extra: Partial<GitStatus> = {}): GitStatus => ({
  branch: "main",
  upstream: "origin/main",
  ahead: 0,
  behind: 0,
  hasCommits: true,
  files: [],
  merging: null,
  ...extra,
});
const session: Session = {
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
};
let calls: unknown[][] = [];

beforeEach(() => {
  calls = [];
  useApp.setState({
    ...initialState,
    refreshGit: async () => {},
    activeProject: "p1",
    sessions: { p1: [session] },
    initGit: async (id) => void calls.push(["init", id]),
    commit: async (target, message) => {
      calls.push(["commit", target, message]);
      return true;
    },
    writeMessage: async (id) => {
      calls.push(["write", id]);
      return "feat: add rows\n\nBody";
    },
  });
});

/** Focuses a pane showing session s1. */
const focusSession = () =>
  useApp.setState({
    layouts: {
      p1: { kind: "single", focus: 0, panes: [{ kind: "session", id: "s1", view: "chat" }] },
    },
  });

test("not a repo shows the init offer", () => {
  useApp.setState({ git: { "p:p1": null } });
  render(<ChangesTab />);
  expect(screen.getByText(/isn't a git repository/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Initialize git" }));
  expect(calls).toEqual([["init", "p1"]]);
});

test("commit is disabled without a message or without changes", () => {
  useApp.setState({ git: { "p:p1": status() } });
  const { unmount } = render(<ChangesTab />);
  const box = () => screen.getByLabelText("Commit message");
  const button = () => screen.getByRole("button", { name: "Commit" });
  fireEvent.change(box(), { target: { value: "feat: x" } });
  expect(button()).toBeDisabled(); // no changes
  unmount();
  useApp.setState({
    git: {
      "p:p1": status({ files: [{ path: "a.rs", code: "M", staged: false, unstaged: true }] }),
    },
  });
  render(<ChangesTab />);
  expect(button()).toBeDisabled(); // no message
  fireEvent.change(box(), { target: { value: "feat: x" } });
  fireEvent.click(button());
  expect(calls).toEqual([["commit", { projectId: "p1" }, "feat: x"]]);
});

test("write with Claude fills the message", async () => {
  focusSession();
  useApp.setState({
    git: {
      "s:s1": status({ files: [{ path: "a.rs", code: "M", staged: false, unstaged: true }] }),
    },
  });
  render(<ChangesTab />);
  fireEvent.click(screen.getByRole("button", { name: /Write with Claude/ }));
  expect(await screen.findByDisplayValue(/feat: add rows/)).toBeInTheDocument();
  expect(calls).toEqual([["write", "s1"]]);
});

test("files show name, folder and status letter", () => {
  render(
    <ChangedFiles
      files={[
        { path: "src/a b/é.ts", code: "M", staged: false, unstaged: true },
        { path: "top.md", code: "?", staged: false, unstaged: true },
      ]}
    />,
  );
  expect(screen.getByText("é.ts")).toBeInTheDocument();
  expect(screen.getByText("src/a b")).toBeInTheDocument();
  expect(screen.getByText("M")).toHaveClass("text-primary");
  expect(screen.getByText("?")).toHaveClass("text-green");
});

test("git errors show their text instead of the init offer", () => {
  useApp.setState({ gitOutput: { "p:p1": { code: "git.missing", message: "spawn failed" } } });
  render(<ChangesTab />);
  expect(screen.getByText(/Git isn't installed/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Initialize git" })).toBeNull();
});

test("Review opens the Review screen, a file row its preview; kept changes rename Commit", () => {
  const openReview = vi.fn(async () => {});
  const openPreview = vi.fn();
  useApp.setState({
    openReview,
    openPreview,
    git: {
      "p:p1": status({
        files: [
          { path: "src/a.rs", code: "M", staged: true, unstaged: false },
          { path: "b.rs", code: "U", staged: true, unstaged: true },
        ],
      }),
    },
  });
  render(<ChangesTab />);
  expect(screen.getByRole("button", { name: "Commit kept changes" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  expect(openReview).toHaveBeenLastCalledWith({ projectId: "p1" });
  fireEvent.click(screen.getByText("a.rs"));
  expect(openPreview).toHaveBeenLastCalledWith({ projectId: "p1" }, "src/a.rs");
  // A conflicted file needs the Review screen's conflict view.
  fireEvent.click(screen.getByText("b.rs"));
  expect(openReview).toHaveBeenLastCalledWith({ projectId: "p1" }, "b.rs");
  expect(openPreview).toHaveBeenCalledTimes(1);
});

test("during a merge the tab shows the banner with Resolve and Abort", () => {
  const openReview = vi.fn(async () => {});
  const endMerge = vi.fn(async () => {});
  useApp.setState({
    openReview,
    endMerge,
    git: {
      "p:p1": status({
        merging: "nexum/x",
        files: [{ path: "a.txt", code: "U", staged: true, unstaged: true }],
      }),
    },
  });
  render(<ChangesTab />);
  expect(screen.getByText("Merging nexum/x → main")).toBeInTheDocument();
  expect(screen.getByText("1 file with conflicts")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Resolve conflicts" }));
  expect(openReview).toHaveBeenCalledWith({ projectId: "p1" });
  fireEvent.click(screen.getByRole("button", { name: "Abort merge" }));
  expect(endMerge).toHaveBeenCalledWith({ projectId: "p1" }, true);
});

test("Pull and merge shows only when the branch is both ahead and behind", () => {
  const pullMerge = vi.fn(async () => {});
  useApp.setState({ pullMerge, git: { "p:p1": status({ ahead: 1, behind: 0 }) } });
  const { unmount } = render(<ChangesTab />);
  expect(screen.queryByRole("button", { name: "Pull and merge" })).toBeNull();
  unmount();
  useApp.setState({ git: { "p:p1": status({ ahead: 1, behind: 2 }) } });
  render(<ChangesTab />);
  fireEvent.click(screen.getByRole("button", { name: "Pull and merge" }));
  expect(pullMerge).toHaveBeenCalledWith({ projectId: "p1" });
});

test("an openable changed file is a keyboard-reachable button", () => {
  const onOpen = vi.fn();
  render(
    <ChangedFiles
      files={[{ path: "src/a.ts", code: "M", staged: false, unstaged: true }]}
      onOpen={onOpen}
    />,
  );
  const row = screen.getByRole("button", { name: /a\.ts/ });
  row.focus();
  fireEvent.keyDown(row, { key: "Enter" });
  fireEvent.click(row);
  expect(onOpen).toHaveBeenCalledWith("src/a.ts");
});
