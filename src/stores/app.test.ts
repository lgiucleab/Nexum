/** Tests for the app store, with the backend API mocked. */
import { beforeEach, expect, test, vi } from "vitest";
import type { Account, AgentEvent, Project, Session } from "../lib/api";

/** Every API call made, by wrapper name. */
const calls: Record<string, unknown[][]> = {};
/** What each mocked wrapper does; plain functions so rejections stay ordinary promises. */
let impl: Record<string, (...args: unknown[]) => unknown> = {};
const NAMES = [
  "appStatus",
  "accountsList",
  "accountsAdd",
  "accountsUpdate",
  "accountsRemove",
  "accountsStatus",
  "usageLatest",
  "projectsList",
  "projectsAdd",
  "projectsPickFolder",
  "sessionsList",
  "sessionsCreate",
  "sessionsMessages",
  "sessionsSend",
  "sessionsAnswerPermission",
  "sessionsStop",
  "sessionsSetOptions",
];
vi.mock("../lib/api", () =>
  Object.fromEntries(
    NAMES.map((name) => [
      name,
      async (...args: unknown[]) => {
        (calls[name] ??= []).push(args);
        return impl[name]?.(...args);
      },
    ]),
  ),
);
/** Channels the store created, newest last. */
const channels: { onmessage: (e: AgentEvent) => void }[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (e: AgentEvent) => void = () => {};
    constructor() {
      channels.push(this);
    }
  },
}));

const { useApp, initialState } = await import("./app");

const account: Account = {
  id: "a1",
  client: "claude",
  name: "Work",
  color: "#d97757",
  configDir: null,
  createdAt: 1,
};
const project: Project = { id: "p1", name: "nexum", path: "/p", createdAt: 1 };
/** A stored session with overrides. */
const session = (id: string, extra: Partial<Session> = {}): Session => ({
  id,
  projectId: "p1",
  accountId: "a1",
  client: "claude",
  title: id,
  model: null,
  mode: "chat",
  worktreePath: null,
  branch: null,
  cliSessionId: null,
  status: "stopped",
  createdAt: 1,
  effort: null,
  permissionMode: null,
  ...extra,
});
const delta = (text: string): AgentEvent => ({ type: "text_delta", text });
/** Lets pending promise callbacks run. */
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  for (const k of Object.keys(calls)) delete calls[k];
  channels.length = 0;
  impl = {
    accountsList: () => [account],
    accountsStatus: () => ({ signedIn: true, method: "claude.ai" }),
    usageLatest: () => null,
    projectsList: () => [project],
    sessionsList: () => [session("s1"), session("s2")],
    sessionsMessages: () => [],
  };
  useApp.setState(initialState);
});

test("load fills accounts, projects and sessions", async () => {
  await useApp.getState().load();
  const s = useApp.getState();
  expect(s.ready).toBe("ok");
  expect(s.accounts).toEqual([account]);
  expect(s.status.a1).toEqual({ signedIn: true, method: "claude.ai" });
  expect(s.projects).toEqual([project]);
  expect(s.sessions.p1.map((x) => x.id)).toEqual(["s1", "s2"]);
});

test("load keeps the startup error and stops there", async () => {
  impl.appStatus = () => Promise.reject({ code: "storage.key_unavailable", message: "x" });
  await useApp.getState().load();
  expect(useApp.getState().ready).toEqual({ code: "storage.key_unavailable", message: "x" });
  expect(calls.accountsList).toBeUndefined();
});

test("events_for_background_session_stay_separate", async () => {
  await useApp.getState().load();
  await useApp.getState().select({ kind: "session", id: "s1" });
  await useApp.getState().send("hi");
  await useApp.getState().select({ kind: "session", id: "s2" });
  channels[0].onmessage(delta("for A"));
  const s = useApp.getState();
  expect(s.events.s1.map((t) => t.event)).toEqual([delta("for A")]);
  expect(s.events.s2).toEqual([]);
});

test("send from a draft creates the session titled by the first line", async () => {
  await useApp.getState().load();
  impl.sessionsCreate = () => session("s3");
  await useApp.getState().select({ kind: "draft", projectId: "p1" });
  await useApp.getState().setOptions({ accountId: "a1", model: "opus" });
  expect(await useApp.getState().send("Fix the PATH bug\nwhen launched from Finder")).toBe(true);
  expect(calls.sessionsCreate[0][0]).toEqual({
    projectId: "p1",
    accountId: "a1",
    client: "claude",
    title: "Fix the PATH bug",
    model: "opus",
    effort: null,
    permissionMode: null,
  });
  expect(useApp.getState().selected).toEqual({ kind: "session", id: "s3" });
  expect(calls.sessionsSend[0].slice(0, 2)).toEqual([
    "s3",
    "Fix the PATH bug\nwhen launched from Finder",
  ]);
});

test("send_during_running_turn_appends_in_order", async () => {
  await useApp.getState().load();
  await useApp.getState().select({ kind: "session", id: "s1" });
  await useApp.getState().send("one");
  channels[0].onmessage({ type: "user_message", text: "one" });
  channels[0].onmessage(delta("a"));
  await useApp.getState().send("two");
  channels[1].onmessage({ type: "user_message", text: "two" });
  channels[0].onmessage(delta("b"));
  expect(useApp.getState().events.s1.map((t) => t.event)).toEqual([
    { type: "user_message", text: "one" },
    delta("a"),
    { type: "user_message", text: "two" },
    delta("b"),
  ]);
});

test("failed_send_shows_error_and_keeps_draft", async () => {
  await useApp.getState().load();
  await useApp.getState().select({ kind: "session", id: "s1" });
  impl.sessionsSend = () => Promise.reject({ code: "cli.missing", message: "no claude" });
  expect(await useApp.getState().send("hi")).toBe(false);
  expect(useApp.getState().error?.code).toBe("cli.missing");
  expect(useApp.getState().selected).toEqual({ kind: "session", id: "s1" });
});

test("turn_end refreshes sessions and account usage", async () => {
  await useApp.getState().load();
  await useApp.getState().select({ kind: "session", id: "s1" });
  await useApp.getState().send("hi");
  const before = { sessions: calls.sessionsList.length, usage: calls.usageLatest.length };
  impl.sessionsList = () => [session("s1", { status: "idle" }), session("s2")];
  impl.usageLatest = () => ({ ts: 1, status: null, usage: {}, costUsd: 0.04 });
  channels[0].onmessage({ type: "turn_end", cost_usd: 0.04, is_error: false });
  await flush();
  expect(calls.sessionsList.length).toBe(before.sessions + 1);
  expect(calls.usageLatest.length).toBe(before.usage + 1);
  expect(useApp.getState().sessions.p1[0].status).toBe("idle");
  expect(useApp.getState().usage.a1?.costUsd).toBe(0.04);
});

test("history is loaded once per session", async () => {
  await useApp.getState().load();
  impl.sessionsMessages = () => [
    { seq: 1, role: "user", event: { type: "user_message", text: "old" }, createdAt: 5 },
  ];
  await useApp.getState().select({ kind: "session", id: "s1" });
  await useApp.getState().select({ kind: "session", id: "s2" });
  await useApp.getState().select({ kind: "session", id: "s1" });
  expect(calls.sessionsMessages.map((c) => c[0])).toEqual(["s1", "s2"]);
  expect(useApp.getState().events.s1).toEqual([
    { event: { type: "user_message", text: "old" }, at: 5 },
  ]);
});

test("addProject does nothing when the picker is cancelled", async () => {
  await useApp.getState().load();
  impl.projectsPickFolder = () => null;
  await useApp.getState().addProject();
  expect(calls.projectsAdd).toBeUndefined();
  expect(useApp.getState().error).toBeNull();
});

test("removing an account in use shows the error and keeps it", async () => {
  await useApp.getState().load();
  impl.accountsRemove = () => Promise.reject({ code: "account.in_use", message: "x" });
  await useApp.getState().removeAccount("a1");
  expect(useApp.getState().error?.code).toBe("account.in_use");
  expect(useApp.getState().accounts).toEqual([account]);
});

test("selecting a session twice while its history loads keeps one copy", async () => {
  await useApp.getState().load();
  impl.sessionsMessages = () => [
    { seq: 1, role: "user", event: { type: "user_message", text: "old" }, createdAt: 5 },
  ];
  await Promise.all([
    useApp.getState().select({ kind: "session", id: "s1" }),
    useApp.getState().select({ kind: "session", id: "s1" }),
  ]);
  expect(useApp.getState().events.s1).toHaveLength(1);
});

test("a failed send re-reads the session so it does not look running", async () => {
  await useApp.getState().load();
  await useApp.getState().select({ kind: "session", id: "s1" });
  const before = calls.sessionsList.length;
  impl.sessionsSend = () => Promise.reject({ code: "cli.missing", message: "no claude" });
  await useApp.getState().send("hi");
  expect(calls.sessionsList.length).toBe(before + 1);
});
