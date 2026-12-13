/** Tests for the Background tasks tab: its badge, its rows' colours, and what each action calls. */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";
import type { AgentEvent, QueueItem, Task, Team } from "../../lib/api";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
const { useApp, initialState } = await import("../../stores/app");
const { RightPanel } = await import("../changes/RightPanel");
const { account, project, session } = await import("../panes/testing");

const pane = (id: string) => ({ kind: "session" as const, id, view: "chat" as const });
const team: Team = {
  id: "tm",
  projectId: "p1",
  name: "Auth",
  auto: false,
  maxRounds: 3,
  reviews: 0,
  createdAt: 1,
  agents: [
    { role: "planner", sessionId: "pl" },
    { role: "builder", sessionId: "bu" },
    { role: "reviewer", sessionId: "re" },
  ],
  handovers: [],
};
const item: QueueItem = {
  id: "q1",
  sessionId: "s1",
  prompt: "Bump the Node version",
  runAfter: Date.now() + 3_600_000,
  window: "five_hour",
  originDevice: null,
  createdAt: 1,
};
const oneShot = (id: string, state: Task["state"]): Task => ({
  id,
  kind: "commit_message",
  sessionId: "s1",
  projectId: "p1",
  accountId: "a1",
  state,
  note: null,
  startedAt: 1,
  endedAt: state === "running" ? null : Date.now(),
});
const asking = [
  { event: { type: "user_message", text: "go" } as AgentEvent, at: 1 },
  { event: { type: "permission_request", id: "r", tool: "Bash", input: {} } as AgentEvent, at: 2 },
];

const actions = {
  open: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
  stopTask: vi.fn(async () => {}),
  dismissTask: vi.fn(async () => {}),
  killTerminal: vi.fn(async () => {}),
  sendQueued: vi.fn(async () => {}),
  cancelQueued: vi.fn(async () => {}),
};

beforeEach(() => {
  localStorage.clear();
  Object.values(actions).forEach((f) => f.mockClear());
  useApp.setState({
    ...initialState,
    ...actions,
    activeProject: "p1",
    projects: [project],
    accounts: [account],
    sessions: {
      p1: [
        session("s1"),
        session("s2", { status: "running", title: "Migrate date utils" }),
        session("pl", { status: "running" }),
        session("bu", { status: "running" }),
        session("re", { status: "running" }),
      ],
    },
    teams: { p1: [team] },
    events: { re: asking },
    commands: { p1: [{ id: "c1", projectId: "p1", command: "bun run dev", createdAt: 1 }] },
    running: { "command:c1": true },
    queue: [item],
    tasks: [oneShot("t1", "running"), oneShot("t2", "done")],
    layouts: { p1: { kind: "single", panes: [pane("s1")], focus: 0 } },
    rightPanel: true,
    panelTabs: { p1: { tabs: [{ id: "b", kind: "tasks" }], active: "b" } },
  });
});

/** The row whose title is `name`. */
const row = (name: string) => screen.getByRole("listitem", { name });

test("the badge counts Running and Needs you only, clay when any needs you", async () => {
  render(<RightPanel />);
  // Running: s2, pl, bu, the command, the one-shot; Needs you: re. Not the queued or done rows.
  const badge = within(screen.getByRole("tab")).getByRole("img", {
    name: "6 tasks running or waiting for you",
  });
  expect(badge).toHaveTextContent("6");
  expect(badge).toHaveClass("bg-attention");
  // The + card's item shows it too.
  await userEvent.click(screen.getByRole("button", { name: en.changes.newTab }));
  const item = screen.getByRole("menuitem", { name: new RegExp(`^${en.changes.tasks}`) });
  expect(within(item).getByRole("img")).toHaveTextContent("6");
});

test("without a question the badge is not clay; with nothing running there is none", () => {
  useApp.setState({ events: {} });
  const { unmount } = render(<RightPanel />);
  expect(within(screen.getByRole("tab")).getByRole("img")).not.toHaveClass("bg-attention");
  unmount();
  useApp.setState({ sessions: { p1: [session("s1")] }, running: {}, tasks: [] });
  render(<RightPanel />);
  expect(within(screen.getByRole("tab")).queryByRole("img")).toBeNull();
});

test("clay only on Running and Needs you", () => {
  render(<RightPanel />);
  const state = (name: string, label: string) => within(row(name)).getByText(label);
  expect(state("Auth · Reviewer", en.tasks.state.needs)).toHaveClass("text-attention-text");
  expect(state("Migrate date utils", en.tasks.state.running)).toHaveClass("text-attention-text");
  expect(state("“Bump the Node version”", en.tasks.state.queued)).not.toHaveClass(
    "text-attention-text",
  );
  const done = within(
    screen.getAllByRole("listitem", { name: en.tasks.oneShot.commit_message })[1],
  );
  expect(done.getByText(en.tasks.state.done)).toHaveClass("text-green");
});

test("each action calls the store's own action", async () => {
  render(<RightPanel />);
  const click = (name: string, button: string, i = 0) =>
    userEvent.click(
      within(screen.getAllByRole("listitem", { name })[i]).getByRole("button", { name: button }),
    );
  // A team agent's Stop stops that agent's chat only.
  await click("Auth · Builder", en.tasks.actions.stop);
  expect(actions.stop).toHaveBeenCalledTimes(1);
  expect(actions.stop).toHaveBeenCalledWith("bu");
  await click("Migrate date utils", en.tasks.actions.open);
  expect(actions.open).toHaveBeenCalledWith({ kind: "session", id: "s2", view: "chat" });
  await click("bun run dev", en.tasks.actions.stop);
  expect(actions.killTerminal).toHaveBeenCalledWith("command:c1");
  await click("“Bump the Node version”", en.tasks.actions.sendNow);
  expect(actions.sendQueued).toHaveBeenCalledWith(item, true);
  await click("“Bump the Node version”", en.tasks.actions.cancel);
  expect(actions.cancelQueued).toHaveBeenCalledWith("q1");
  await click(en.tasks.oneShot.commit_message, en.tasks.actions.stop, 0);
  expect(actions.stopTask).toHaveBeenCalledWith("t1");
  await click(en.tasks.oneShot.commit_message, en.tasks.actions.dismiss, 1);
  expect(actions.dismissTask).toHaveBeenCalledWith("t2");
});

test("with nothing in the background, one line says so", () => {
  useApp.setState({ sessions: { p1: [] }, teams: {}, running: {}, queue: [], tasks: [] });
  render(<RightPanel />);
  expect(screen.getByText(en.tasks.empty)).toBeInTheDocument();
});
