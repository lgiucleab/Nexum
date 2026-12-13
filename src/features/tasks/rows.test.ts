/** Tests for the Background tasks selector: what is listed, its state, its actions, and the order. */
import { beforeEach, expect, test, vi } from "vitest";
import type { AgentEvent, QueueItem, Task, Team } from "../../lib/api";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { initialState } = await import("../../stores/app");
const { backgroundTasks, badge } = await import("./rows");
const { account, project, session } = await import("../panes/testing");
type State = typeof initialState;

const pane = (id: string) => ({ kind: "session" as const, id, view: "chat" as const });
const other = { ...project, id: "p2", name: "api" };
/** An open permission question. */
const asking: AgentEvent[] = [
  { type: "user_message", text: "go" },
  { type: "permission_request", id: "r1", tool: "Bash", input: {} },
] as AgentEvent[];
const timed = (events: AgentEvent[]) => events.map((event, i) => ({ event, at: i + 1 }));

let state: State;
beforeEach(() => {
  state = {
    ...initialState,
    activeProject: "p1",
    projects: [other, project],
    accounts: [account],
    sessions: { p1: [], p2: [] },
    layouts: { p1: { kind: "single", panes: [pane("s1")], focus: 0 } },
  };
});

/** Every listed row's key, by group. */
const keys = (s: State) =>
  backgroundTasks(s).map((g) => [g.projectId, g.rows.map((r) => r.key)] as const);

test("an on-screen running chat is not listed; an off-screen one is", () => {
  state.sessions.p1 = [
    session("s1", { status: "running" }),
    session("s2", { status: "running" }),
    session("s3", { status: "idle" }),
  ];
  const rows = backgroundTasks(state)[0].rows;
  expect(rows.map((r) => r.key)).toEqual(["chat:s2"]);
  expect(rows[0]).toMatchObject({ kind: "chat", state: "running", actions: ["open", "stop"] });
});

test("an open permission question makes Needs you, first in its group", () => {
  state.sessions.p1 = [session("s2", { status: "running" }), session("s3", { status: "running" })];
  state.events = { s3: timed(asking) };
  const rows = backgroundTasks(state)[0].rows;
  expect(rows.map((r) => [r.key, r.state])).toEqual([
    ["chat:s3", "needs"],
    ["chat:s2", "running"],
  ]);
});

test("a side chat shown in the Side chat tab is not listed", () => {
  state.sessions.p1 = [session("s1"), session("x1", { parentSessionId: "s1", status: "running" })];
  expect(keys(state)).toEqual([["p1", ["chat:x1"]]]);
  state.rightPanel = true;
  state.panelTabs = { p1: { tabs: [{ id: "t", kind: "sidechat" }], active: "t" } };
  expect(keys(state)).toEqual([]);
});

test("a shell shown in a Terminal tab is not listed; one in another tab is", () => {
  state.sessions.p1 = [session("s1")];
  state.rightPanel = true;
  state.panelTabs = {
    p1: {
      tabs: [
        { id: "t1", kind: "terminal" },
        { id: "t2", kind: "terminal" },
      ],
      active: "t1",
    },
  };
  state.running = { "panel:s:s1:t1": true, "panel:s:s1:t2": true };
  const rows = backgroundTasks(state)[0].rows;
  expect(rows.map((r) => r.key)).toEqual(["panel:s:s1:t2"]);
  expect(rows[0]).toMatchObject({ kind: "panelShell", tabId: "t2", sessionId: "s1" });
});

test("commands and shells in a pane are not listed; off-screen ones are, with Stop", () => {
  state.commands = { p1: [{ id: "c1", projectId: "p1", command: "bun run dev", createdAt: 1 }] };
  state.terminalsByProject = { p1: [{ id: "t1" }, { id: "t2" }] };
  state.layouts.p1 = { kind: "two", panes: [pane("s1"), { kind: "terminal", id: "t1" }], focus: 0 };
  state.running = { "command:c1": true, "terminal:t1": true, "terminal:t2": true, "cli:s9": false };
  const rows = backgroundTasks(state)[0].rows;
  expect(rows.map((r) => [r.key, r.title])).toEqual([
    ["command:c1", "bun run dev"],
    ["terminal:t2", ""],
  ]);
  expect(rows[0].actions).toEqual(["open", "stop"]);
});

test("groups put the active project first and Accounts last", () => {
  state.sessions.p2 = [session("o1", { projectId: "p2", status: "running" })];
  state.sessions.p1 = [session("s2", { status: "running" })];
  const limits: Task = {
    id: "k1",
    kind: "limits",
    sessionId: null,
    projectId: null,
    accountId: "a1",
    state: "done",
    note: "read",
    startedAt: 1,
    endedAt: Date.now(),
  };
  state.tasks = [limits];
  expect(keys(state)).toEqual([
    ["p1", ["chat:s2"]],
    ["p2", ["chat:o1"]],
    [null, ["task:k1"]],
  ]);
});

test("queued items sort by run_after; other devices' have no Send now; a failed send has Retry", () => {
  state.sessions.p1 = [session("s1"), session("s2")];
  const q = (id: string, runAfter: number, extra: Partial<QueueItem> = {}): QueueItem => ({
    id,
    sessionId: "s1",
    prompt: `do ${id}`,
    runAfter,
    window: "five_hour",
    originDevice: null,
    createdAt: 1,
    ...extra,
  });
  state.queue = [
    q("late", 30),
    q("soon", 10),
    q("remote", 20, { originDevice: "d2" }),
    q("bad", 40),
  ];
  state.queueRetry = { bad: { failedAt: 5 } };
  const rows = backgroundTasks(state)[0].rows;
  expect(rows.map((r) => [r.key, r.state, r.actions])).toEqual([
    ["queue:soon", "queued", ["sendNow", "cancel"]],
    ["queue:remote", "queued", ["cancel"]],
    ["queue:late", "queued", ["sendNow", "cancel"]],
    ["queue:bad", "failed", ["retry", "cancel"]],
  ]);
  expect(rows[1].fromDevice).toBe(true);
});

test("an off-screen team agent and a waiting hand-over are listed; on-screen ones are not", () => {
  const team: Team = {
    id: "tm",
    projectId: "p1",
    name: "Auth",
    auto: false,
    maxRounds: 3,
    reviews: 0,
    createdAt: 1,
    agents: [
      { role: "planner", sessionId: "s1" },
      { role: "builder", sessionId: "b1" },
      { role: "reviewer", sessionId: "r1" },
    ],
    handovers: [
      { id: "h1", from: "planner", to: "builder", text: "", withDiff: false, createdAt: 1 },
      { id: "h2", from: "reviewer", to: "builder", text: "", withDiff: false, createdAt: 2 },
    ],
  };
  state.teams = { p1: [team] };
  state.sessions.p1 = [
    session("s1", { status: "running" }),
    session("b1", { status: "running" }),
    session("r1"),
  ];
  const rows = backgroundTasks(state)[0].rows;
  expect(rows.map((r) => [r.key, r.kind, r.state, r.role])).toEqual([
    ["handover:h2", "handOver", "needs", "reviewer"],
    ["chat:b1", "agent", "running", "builder"],
  ]);
  // Stop on an agent stops that agent's chat only.
  expect(rows[1]).toMatchObject({ sessionId: "b1", actions: ["open", "stop"] });
});

test("one-shots show their state; Stop while running, Dismiss once finished", () => {
  const t = (id: string, s: Task["state"]): Task => ({
    id,
    kind: "continue_here",
    sessionId: "s1",
    projectId: "p1",
    accountId: "a1",
    state: s,
    note: s === "failed" ? "cli.failed" : null,
    startedAt: 1,
    endedAt: s === "running" ? null : Date.now(),
  });
  state.tasks = [t("a", "running"), t("b", "done"), t("c", "failed"), t("d", "stopped")];
  const rows = backgroundTasks(state)[0].rows;
  expect(rows.map((r) => [r.key, r.state, r.actions])).toEqual([
    ["task:a", "running", ["stop"]],
    ["task:c", "failed", ["dismiss"]],
    ["task:d", "stopped", ["dismiss"]],
    ["task:b", "done", ["dismiss"]],
  ]);
  // A finished one leaves after an hour, even if the backend said nothing since.
  state.tasks = [{ ...t("old", "done"), endedAt: Date.now() - 60 * 60_000 }];
  expect(backgroundTasks(state)).toEqual([]);
});

test("the badge counts Running and Needs you only, and says when any needs you", () => {
  expect(badge(state)).toEqual({ count: 0, needs: false });
  state.sessions.p1 = [session("s2", { status: "running" }), session("s3", { status: "running" })];
  state.queue = [
    {
      id: "q",
      sessionId: "s2",
      prompt: "x",
      runAfter: 1,
      window: "five_hour",
      originDevice: null,
      createdAt: 1,
    },
  ];
  state.tasks = [
    {
      id: "k",
      kind: "limits",
      sessionId: null,
      projectId: null,
      accountId: "a1",
      state: "running",
      note: null,
      startedAt: 1,
      endedAt: null,
    },
  ];
  expect(badge(state)).toEqual({ count: 2, needs: false });
  state.events = { s3: timed(asking) };
  expect(badge(state)).toEqual({ count: 2, needs: true });
});
