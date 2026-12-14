/** Tests for the project heading's diff counts. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

let editors: { id: string; name: string }[] = [];
let editorsGate: Promise<void> = Promise.resolve();
const openInEditor = vi.fn<(target: object, editor: string) => Promise<void>>();
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<object>()),
  gitStatus: async () => null,
  listEditors: async () => {
    await editorsGate;
    return editors;
  },
  openInEditor: (target: object, editor: string) => openInEditor(target, editor),
}));
vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState } = await import("../../stores/app");
const { ProjectGroup, SettledFold } = await import("./ProjectGroup");
const { Sidebar } = await import("./Sidebar");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { forgetEditors } = await import("./OpenInEditor");

const project = { id: "p1", name: "nexum", path: "/p", createdAt: 1 };
const group = () => (
  <ProjectGroup project={project} drafting={false} onNewSession={() => {}}>
    {null}
  </ProjectGroup>
);

beforeEach(() => {
  useApp.setState(initialState);
  forgetEditors();
  localStorage.clear();
  editors = [];
  editorsGate = Promise.resolve();
  openInEditor.mockReset();
  openInEditor.mockResolvedValue(undefined);
});

test("project heading shows diff counts or clean", () => {
  useApp.setState({ counts: { p1: { added: 42, removed: 7, untracked: 1 } } });
  const { unmount } = render(group());
  expect(screen.getByText("+42")).toHaveClass("text-green");
  expect(screen.getByText("−7")).toHaveClass("text-red");
  unmount();
  useApp.setState({ counts: { p1: { added: 0, removed: 0, untracked: 0 } } });
  const second = render(group());
  expect(screen.getByText("clean")).toBeInTheDocument();
  second.unmount();
  useApp.setState({ counts: { p1: null } });
  render(group());
  expect(screen.queryByText("clean")).toBeNull();
  expect(screen.queryByText(/^\+/)).toBeNull();
});

test("project_without_path_shows_choose_folder", () => {
  const chooseFolder = vi.fn(async () => {});
  useApp.setState({ chooseFolder });
  render(
    <ProjectGroup project={{ ...project, path: null }} drafting={false} onNewSession={() => {}}>
      {null}
    </ProjectGroup>,
  );
  expect(screen.getByText(/Not on this device/)).toBeInTheDocument();
  // No folder here, so no new session yet.
  expect(screen.queryByRole("button", { name: /New session/ })).toBeNull();
  screen.getByRole("button", { name: "Choose folder…" }).click();
  expect(chooseFolder).toHaveBeenCalledWith("p1");
});

/** Right-clicks the project heading. */
const rightClick = () => fireEvent.contextMenu(screen.getByText("nexum"));

test("right-click shows Open in Cursor", async () => {
  editors = [
    { id: "cursor", name: "Cursor" },
    { id: "zed", name: "Zed" },
  ];
  render(group());
  // Let the editor list load before the menu opens.
  await screen.findByTitle("/p");
  await act(async () => {});
  rightClick();
  fireEvent.click(await screen.findByText("Open in Cursor"));
  expect(openInEditor).toHaveBeenCalledWith({ projectId: "p1" }, "cursor");
});

test("no editor shows a disabled item", async () => {
  render(group());
  await act(async () => {});
  rightClick();
  const item = await screen.findByText("No code editor found");
  expect(item).toHaveAttribute("data-disabled");
});

test("open failure reaches the error bar", async () => {
  editors = [{ id: "cursor", name: "Cursor" }];
  const error = { code: "editor.failed", message: "x" };
  openInEditor.mockRejectedValue(error);
  render(group());
  await act(async () => {});
  rightClick();
  fireEvent.click(await screen.findByText("Open in Cursor"));
  await waitFor(() => expect(useApp.getState().error).toEqual(error));
});

test("the menu never says no editor before the list has loaded", async () => {
  editors = [{ id: "cursor", name: "Cursor" }];
  let release = () => {};
  editorsGate = new Promise<void>((r) => (release = r));
  render(group());
  rightClick();
  await screen.findByRole("menu");
  expect(screen.queryByText("No code editor found")).toBeNull();
  release();
  expect(await screen.findByText("Open in Cursor")).toBeInTheDocument();
});

const texts = { fresh: "fresh card", a: "old a", b: "old b" };

test("settled sessions fold into one row", () => {
  render(
    <ProjectGroup project={project} drafting={false} onNewSession={() => {}}>
      <div>{texts.fresh}</div>
      <SettledFold rows={[<div key="a">{texts.a}</div>, <div key="b">{texts.b}</div>]} />
    </ProjectGroup>,
  );
  expect(screen.getByText("fresh card")).toBeInTheDocument();
  expect(screen.queryByText("old a")).toBeNull();
  fireEvent.click(screen.getByText("Settled 2 ›"));
  expect(screen.getByText("old a")).toBeInTheDocument();
  expect(screen.getByText("old b")).toBeInTheDocument();
});

/** A store with three sessions: one fresh, two a week old. */
function seedSidebar(selectedId?: string, extra: Record<string, unknown> = {}) {
  const old = Date.now() - 7 * 86_400_000;
  const mk = (id: string, title: string, at: number) => ({
    id,
    projectId: "p1",
    accountId: "a1",
    client: "claude" as const,
    title,
    model: null,
    mode: "chat" as const,
    worktreePath: null,
    branch: null,
    cliSessionId: null,
    status: "idle" as const,
    createdAt: at,
    effort: null,
    permissionMode: null,
    originDevice: null,
    handedTo: null,
    lastActivityAt: at,
  });
  const stopped = extra.stoppedS1
    ? { status: "stopped" as const, lastActivityAt: Date.now() - 3_600_000 }
    : {};
  delete extra.stoppedS1;
  useApp.setState({
    projects: [project],
    sessions: {
      p1: [
        { ...mk("s1", "fresh one", Date.now()), ...stopped },
        mk("s2", "old two", old),
        mk("s3", "old three", old),
      ],
    },
    ...extra,
    ...(selectedId
      ? {
          activeProject: "p1",
          layouts: {
            p1: {
              kind: "single",
              panes: [{ kind: "session", id: selectedId, view: "chat" }],
              focus: 0,
            },
          },
        }
      : {}),
  } as never);
  render(
    <TooltipProvider>
      <Sidebar />
    </TooltipProvider>,
  );
}

test("sidebar folds old sessions and the click shows all three", () => {
  seedSidebar();
  expect(screen.getByText("fresh one")).toBeInTheDocument();
  expect(screen.queryByText("old two")).toBeNull();
  fireEvent.click(screen.getByText("Settled 2 ›"));
  expect(screen.getByText("old two")).toBeInTheDocument();
  expect(screen.getByText("old three")).toBeInTheDocument();
});

test("search shows settled matches", () => {
  seedSidebar();
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "old" } });
  expect(screen.getByText("old two")).toBeInTheDocument();
  expect(screen.queryByText(/^Settled/)).toBeNull();
});

test("the selected session never folds", () => {
  seedSidebar("s2");
  expect(screen.getByText("old two")).toBeInTheDocument();
  expect(screen.queryByText("old three")).toBeNull();
  expect(screen.getByText("Settled 1 ›")).toBeInTheDocument();
});

test("a stopped session with no loaded history shows Done", () => {
  seedSidebar(undefined, { stoppedS1: true });
  expect(screen.getByText("Done")).toBeInTheDocument();
});

test("a session open in an unfocused pane never folds", () => {
  seedSidebar(undefined, {
    activeProject: "p1",
    layouts: {
      p1: {
        kind: "two",
        panes: [
          { kind: "session", id: "s1", view: "chat" },
          { kind: "session", id: "s2", view: "chat" },
        ],
        focus: 0,
      },
    },
  });
  expect(screen.getByText("old two")).toBeInTheDocument();
  expect(screen.queryByText("old three")).toBeNull();
});

test("a session with a queued prompt never folds", () => {
  seedSidebar(undefined, {
    queue: [
      {
        id: "q1",
        sessionId: "s2",
        prompt: "x",
        runAfter: 1,
        window: "any",
        originDevice: null,
        createdAt: 1,
      },
    ],
  });
  expect(screen.getByText("old two")).toBeInTheDocument();
  expect(screen.queryByText("old three")).toBeNull();
});

test("side chats get no row and no place in Settled; their main chat shows the mark; search finds them", () => {
  const old = Date.now() - 7 * 86_400_000;
  const session = (id: string, title: string, at: number, parent?: string) => ({
    id,
    projectId: "p1",
    accountId: "a1",
    client: "claude" as const,
    title,
    model: null,
    mode: "chat" as const,
    worktreePath: null,
    branch: null,
    cliSessionId: null,
    status: "idle" as const,
    createdAt: at,
    effort: null,
    permissionMode: "plan",
    originDevice: null,
    handedTo: null,
    lastActivityAt: at,
    parentSessionId: parent ?? null,
  });
  useApp.setState({
    projects: [project],
    sessions: {
      p1: [
        session("s1", "main one", Date.now()),
        session("s2", "old two", old),
        session("x1", "side question", Date.now(), "s1"),
        session("x2", "old side", old, "s1"),
      ],
    },
  });
  render(
    <TooltipProvider>
      <Sidebar />
    </TooltipProvider>,
  );
  expect(screen.queryByText("side question")).toBeNull();
  expect(screen.getByRole("img", { name: "2 side chats" })).toBeInTheDocument();
  expect(screen.getByText("Settled 1 ›")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "side" } });
  expect(screen.getByText("side question")).toBeInTheDocument();
  expect(screen.getByText("old side")).toBeInTheDocument();
});
