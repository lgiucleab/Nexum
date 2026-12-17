/** Tests for the app store, with the backend API mocked. */
import { beforeEach, expect, test, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import i18n from "../i18n";
import type { Account, AgentEvent, GitStatus, Project, Session } from "../lib/api";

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
  "sessionsOpenCli",
  "sessionsCloseCli",
  "ptyOpenShell",
  "commandsList",
  "commandsAdd",
  "commandsRemove",
  "commandsRun",
  "layoutsGet",
  "layoutsSave",
  "gitStatus",
  "gitCounts",
  "gitCommit",
  "gitPull",
  "gitPush",
  "gitInit",
  "gitWriteMessage",
  "sessionsDeleteWorktree",
  "sessionsContinueHere",
  "sessionsHandOff",
  "sessionsSideContext",
  "sessionsOpenAsChat",
  "sessionsUpdate",
  "sessionsDelete",
  "projectsRemove",
  "sessionsFork",
  "sectionsList",
  "sectionsCreate",
  "sectionsRename",
  "sectionsDelete",
  "queueList",
  "queueAdd",
  "queueRemove",
  "queueClaim",
  "notify",
  "reviewDiff",
  "reviewApply",
  "reviewFile",
  "gitMergeWorktree",
  "gitOpenPr",
  "gitWorktreeCounts",
  "gitPullMerge",
  "gitMergeEnd",
  "conflictFile",
  "conflictResolve",
  "conflictRestart",
  "conflictMarkResolved",
  "teamsList",
  "teamCreate",
  "teamSendHandover",
  "teamDismissHandover",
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

/** Tauri event listeners the store registered, by event name. */
const listeners = new Map<string, (e: { payload: unknown }) => void>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, fn: (e: { payload: unknown }) => void) => {
    listeners.set(name, fn);
    return () => {};
  },
}));

/** The fake terminal registry: what started, what is live, and its subscriber. */
const term = {
  started: [] as string[],
  killed: [] as string[],
  live: new Set<string>(),
  listener: (() => {}) as (key: string, running: boolean, code?: number | null) => void,
};
vi.mock("../features/terminals/registry", () => ({
  terminals: {
    start: async (key: string, open: (c: number, r: number, ch: unknown) => Promise<string>) => {
      if (term.live.has(key)) return;
      term.started.push(key);
      term.live.add(key);
      await open(80, 24, {});
    },
    kill: async (key: string) => {
      term.killed.push(key);
      term.live.delete(key);
    },
    isRunning: (key: string) => term.live.has(key),
    subscribe: (fn: typeof term.listener) => {
      term.listener = fn;
      return () => {};
    },
  },
}));

const {
  useApp,
  useAppQuiet,
  initialState,
  focusedContent,
  panelTarget,
  worktreeDefault,
  chatAccounts,
  claudeAccounts,
  compareOpen,
  sideKey,
  shownSideChat,
} = await import("./app");

const account: Account = {
  id: "a1",
  client: "claude",
  name: "Work",
  color: "#d97757",
  configDir: null,
  icon: null,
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
  originDevice: null,
  handedTo: null,
  lastActivityAt: null,
  ...extra,
});
const delta = (text: string): AgentEvent => ({ type: "text_delta", text });
/** Lets pending promise callbacks run. */
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  // Nexum in the background, so notifications go out.
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  for (const k of Object.keys(calls)) delete calls[k];
  channels.length = 0;
  term.started = [];
  term.killed = [];
  term.live.clear();
  impl = {
    accountsList: () => [account],
    accountsStatus: () => ({ signedIn: true, method: "claude.ai" }),
    usageLatest: () => null,
    projectsList: () => [project],
    sessionsList: () => [session("s1"), session("s2")],
    sessionsMessages: () => [],
    commandsList: () => [],
    layoutsGet: () => null,
    queueList: () => [],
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
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().send({ sessionId: "s1" }, "hi");
  await useApp.getState().open({ kind: "session", id: "s2", view: "chat" });
  channels[0].onmessage(delta("for A"));
  const s = useApp.getState();
  expect(s.events.s1.map((t) => t.event)).toEqual([delta("for A")]);
  expect(s.events.s2).toEqual([]);
});

test("send from a draft creates the session titled by the first line", async () => {
  await useApp.getState().load();
  impl.sessionsCreate = () => session("s3");
  await useApp.getState().open({ kind: "draft", projectId: "p1" });
  await useApp.getState().setOptions(null, { accountId: "a1", model: "opus" });
  expect(
    await useApp
      .getState()
      .send({ draftProjectId: "p1" }, "Fix the PATH bug\nwhen launched from Finder"),
  ).toBe(true);
  expect(calls.sessionsCreate[0][0]).toEqual({
    projectId: "p1",
    accountId: "a1",
    client: "claude",
    title: "Fix the PATH bug",
    model: "opus",
    effort: null,
    permissionMode: null,
    useWorktree: false,
  });
  expect(focusedContent(useApp.getState())).toEqual({ kind: "session", id: "s3", view: "chat" });
  expect(calls.sessionsSend[0].slice(0, 2)).toEqual([
    "s3",
    "Fix the PATH bug\nwhen launched from Finder",
  ]);
});

test("streamed text pieces in a row are kept as one event", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().send({ sessionId: "s1" }, "hi");
  const before = useApp.getState().events.s1;
  channels[0].onmessage(delta("Hel"));
  channels[0].onmessage(delta("lo"));
  channels[0].onmessage({ type: "turn_end", cost_usd: null, is_error: false });
  channels[0].onmessage(delta("again"));
  expect(useApp.getState().events.s1.map((t) => t.event)).toEqual([
    delta("Hello"),
    { type: "turn_end", cost_usd: null, is_error: false },
    delta("again"),
  ]);
  // The earlier array is left as it was, so memoized views still see a change.
  expect(before).toEqual([]);
});

test("send_during_running_turn_appends_in_order", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().send({ sessionId: "s1" }, "one");
  channels[0].onmessage({ type: "user_message", text: "one" });
  channels[0].onmessage(delta("a"));
  await useApp.getState().send({ sessionId: "s1" }, "two");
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
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  impl.sessionsSend = () => Promise.reject({ code: "cli.missing", message: "no claude" });
  expect(await useApp.getState().send({ sessionId: "s1" }, "hi")).toBe(false);
  expect(useApp.getState().error?.code).toBe("cli.missing");
  expect(focusedContent(useApp.getState())).toEqual({ kind: "session", id: "s1", view: "chat" });
});

test("turn_end refreshes sessions and account usage", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().send({ sessionId: "s1" }, "hi");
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
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().open({ kind: "session", id: "s2", view: "chat" });
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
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
    useApp.getState().open({ kind: "session", id: "s1", view: "chat" }),
    useApp.getState().open({ kind: "session", id: "s1", view: "chat" }),
  ]);
  expect(useApp.getState().events.s1).toHaveLength(1);
});

test("a failed send re-reads the session so it does not look running", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  const before = calls.sessionsList.length;
  impl.sessionsSend = () => Promise.reject({ code: "cli.missing", message: "no claude" });
  await useApp.getState().send({ sessionId: "s1" }, "hi");
  expect(calls.sessionsList.length).toBe(before + 1);
});

test("opening a session from another project switches the active project", async () => {
  const other: Project = { id: "p2", name: "site", path: "/q", createdAt: 2 };
  impl.projectsList = () => [project, other];
  impl.sessionsList = (projectId) =>
    projectId === "p2" ? [session("s9", { projectId: "p2" })] : [session("s1")];
  await useApp.getState().load();
  expect(useApp.getState().activeProject).toBe("p1");
  await useApp.getState().open({ kind: "session", id: "s9", view: "chat" });
  const s = useApp.getState();
  expect(s.activeProject).toBe("p2");
  expect(s.layouts.p2.panes[0]).toEqual({ kind: "session", id: "s9", view: "chat" });
  expect(s.layouts.p1?.panes[0] ?? null).toBeNull();
});

test("cli_exit_returns_pane_to_chat", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().openCli("s1");
  expect(term.started).toEqual(["cli:s1"]);
  expect(calls.sessionsOpenCli[0][0]).toBe("s1");
  expect(focusedContent(useApp.getState())).toEqual({ kind: "session", id: "s1", view: "cli" });
  const before = calls.sessionsList.length;
  term.listener("cli:s1", false);
  await flush();
  expect(focusedContent(useApp.getState())).toEqual({ kind: "session", id: "s1", view: "chat" });
  expect(calls.sessionsList.length).toBe(before + 1);
});

test("runCommand starts once and opens the pane", async () => {
  impl.commandsList = () => [{ id: "c1", projectId: "p1", command: "bun run dev", createdAt: 1 }];
  await useApp.getState().load();
  await useApp.getState().runCommand("c1");
  await useApp.getState().runCommand("c1");
  expect(term.started).toEqual(["command:c1"]);
  expect(calls.commandsRun).toHaveLength(1);
  expect(focusedContent(useApp.getState())).toEqual({ kind: "command", id: "c1" });
  expect(useApp.getState().running["command:c1"]).toBeUndefined(); // only the registry's events set it
  term.listener("command:c1", true);
  expect(useApp.getState().running["command:c1"]).toBe(true);
});

test("every layout change is saved", async () => {
  await useApp.getState().load();
  const app = useApp.getState();
  await app.open({ kind: "session", id: "s1", view: "chat" });
  app.setLayoutKind("two");
  app.placeInPane(1, { kind: "session", id: "s2", view: "chat" });
  app.clearPane(0);
  expect(calls.layoutsSave).toHaveLength(4);
  expect(calls.layoutsSave[3][0]).toEqual({
    projectId: "p1",
    kind: "single",
    panes: [{ kind: "session", id: "s2", view: "chat" }],
  });
});

test("openCli on a CLI that is still running shows it again", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().openCli("s1");
  useApp.getState().clearPane(0);
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().openCli("s1");
  expect(calls.sessionsOpenCli).toHaveLength(1);
  expect(focusedContent(useApp.getState())).toEqual({ kind: "session", id: "s1", view: "cli" });
});

test("a session whose CLI view still runs opens in the CLI view", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().openCli("s1");
  useApp.getState().clearPane(0);
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  expect(focusedContent(useApp.getState())).toEqual({ kind: "session", id: "s1", view: "cli" });
  useApp.getState().setLayoutKind("two");
  useApp.getState().placeInPane(1, { kind: "session", id: "s1", view: "chat" });
  expect(useApp.getState().layouts.p1.panes).toEqual([
    null,
    { kind: "session", id: "s1", view: "cli" },
  ]);
});

test("dropping another project's session is ignored", async () => {
  const other: Project = { id: "p2", name: "site", path: "/q", createdAt: 2 };
  impl.projectsList = () => [project, other];
  impl.sessionsList = (projectId) =>
    projectId === "p2" ? [session("s9", { projectId: "p2" })] : [session("s1")];
  await useApp.getState().load();
  useApp.getState().placeInPane(0, { kind: "session", id: "s9", view: "chat" });
  expect(useApp.getState().layouts.p1.panes).toEqual([null]);
});

/** A git status with overrides. */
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

test("turn_end refreshes the session's git status and project counts", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().send({ sessionId: "s1" }, "hi");
  impl.gitStatus = () =>
    status({ files: [{ path: "a.rs", code: "M", staged: false, unstaged: true }] });
  impl.gitCounts = () => ({ added: 3, removed: 1, untracked: 0 });
  delete calls.gitStatus;
  delete calls.gitCounts;
  channels[0].onmessage({ type: "turn_end", cost_usd: 0, is_error: false });
  await flush();
  expect(calls.gitStatus).toEqual([[{ sessionId: "s1" }]]);
  expect(calls.gitCounts).toEqual([["p1"]]);
  expect(useApp.getState().git["s:s1"]).toEqual(
    status({ files: [{ path: "a.rs", code: "M", staged: false, unstaged: true }] }),
  );
  expect(useApp.getState().counts.p1).toEqual({ added: 3, removed: 1, untracked: 0 });
});

test("worktree is pre-selected only when another session is active in a repo with commits", async () => {
  await useApp.getState().load();
  const s = () => useApp.getState();
  useApp.setState({ git: { "p:p1": status() } });
  expect(worktreeDefault(s(), "p1")).toBe(false); // nothing else running
  useApp.setState({ sessions: { p1: [session("s1", { status: "running" })] } });
  expect(worktreeDefault(s(), "p1")).toBe(true);
  useApp.setState({ git: { "p:p1": status({ hasCommits: false }) } });
  expect(worktreeDefault(s(), "p1")).toBe(false); // no commit to branch from
  useApp.setState({ git: { "p:p1": null } });
  expect(worktreeDefault(s(), "p1")).toBe(false); // not a repository
  useApp.setState({
    git: { "p:p1": status() },
    sessions: { p1: [session("s1")] },
    running: { "cli:s1": true },
  });
  expect(worktreeDefault(s(), "p1")).toBe(true); // a CLI view counts as active
});

test("draft sends its explicit worktree choice over the default", async () => {
  await useApp.getState().load();
  impl.sessionsCreate = () => session("s3");
  useApp.setState({
    git: { "p:p1": status() },
    sessions: { p1: [session("s1", { status: "running" })] },
  });
  await useApp.getState().open({ kind: "draft", projectId: "p1" });
  await useApp.getState().setOptions(null, { accountId: "a1", useWorktree: false });
  await useApp.getState().send({ draftProjectId: "p1" }, "go");
  expect((calls.sessionsCreate[0][0] as { useWorktree: boolean }).useWorktree).toBe(false);
});

test("commit failure keeps git's text for the panel and refreshes nothing else", async () => {
  await useApp.getState().load();
  impl.gitCommit = () => Promise.reject({ code: "git.failed", message: "hook rejected" });
  delete calls.gitStatus;
  expect(await useApp.getState().commit({ sessionId: "s1" }, "feat: x")).toBe(false);
  expect(useApp.getState().gitOutput["s:s1"]).toEqual({
    code: "git.failed",
    message: "hook rejected",
  });
  expect(useApp.getState().error).toBeNull();
  expect(calls.gitStatus).toBeUndefined();
  // A later success clears it and refreshes.
  impl.gitCommit = () => undefined;
  expect(await useApp.getState().commit({ sessionId: "s1" }, "feat: x")).toBe(true);
  expect(useApp.getState().gitOutput["s:s1"]).toBeUndefined();
  expect(calls.gitStatus).toEqual([[{ sessionId: "s1" }]]);
});

test("panel follows the focused pane", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  expect(panelTarget(useApp.getState())).toEqual({ sessionId: "s1" });
  await useApp.getState().open({ kind: "draft", projectId: "p1" });
  expect(panelTarget(useApp.getState())).toEqual({ projectId: "p1" });
  useApp.getState().placeInPane(useApp.getState().layouts.p1.focus, null);
  expect(panelTarget(useApp.getState())).toEqual({ projectId: "p1" });
  useApp.setState({ activeProject: null });
  expect(panelTarget(useApp.getState())).toBeNull();
});

test("a status error is not shown as not a repository", async () => {
  await useApp.getState().load();
  impl.gitStatus = () => Promise.reject({ code: "git.missing", message: "no git" });
  await useApp.getState().refreshGit({ projectId: "p1" });
  expect(useApp.getState().git["p:p1"]).toBeUndefined();
  expect(useApp.getState().gitOutput["p:p1"]?.code).toBe("git.missing");
  // A later success clears the stale error.
  impl.gitStatus = () => status();
  await useApp.getState().refreshGit({ projectId: "p1" });
  expect(useApp.getState().gitOutput["p:p1"]).toBeUndefined();
});

test("refreshing a worktree session's git also reads its counts vs base", async () => {
  impl.sessionsList = () => [
    session("s1", { worktreePath: "/w/s1", branch: "nexum/x" }),
    session("s2"),
  ];
  impl.gitStatus = () => status();
  impl.gitWorktreeCounts = () => ({ added: 4, removed: 1, untracked: 2 });
  await useApp.getState().load();
  await useApp.getState().refreshGit({ sessionId: "s1" });
  expect(useApp.getState().counts["s:s1"]).toEqual({ added: 4, removed: 1, untracked: 2 });
  // A session in the project folder has no counts of its own.
  await useApp.getState().refreshGit({ sessionId: "s2" });
  expect(calls.gitWorktreeCounts).toEqual([["s1"]]);
});

test("refreshAccount maps a null status to unknown and does not ask usage for a gemini account", async () => {
  const gemini: Account = { ...account, id: "g1", client: "gemini" };
  impl.accountsList = () => [gemini];
  impl.accountsStatus = () => null;
  await useApp.getState().load();
  const before = calls.usageLatest?.length ?? 0;
  await useApp.getState().refreshAccount("g1");
  expect(useApp.getState().status.g1).toBe("unknown");
  expect(calls.usageLatest?.length ?? 0).toBe(before);
});

test("new-session account choices list Claude and OpenCode accounts", () => {
  const codex: Account = { ...account, id: "x1", client: "codex" };
  const opencode: Account = { ...account, id: "o1", client: "open_code" };
  expect(chatAccounts([account, codex, opencode])).toEqual([account, opencode]);
});

test("Compare and Hand off keep to Claude accounts", () => {
  const opencode: Account = { ...account, id: "o1", client: "open_code" };
  expect(claudeAccounts([account, opencode])).toEqual([account]);
});

test("addAccount sends the chosen provider", async () => {
  impl.accountsAdd = (client, name) => ({ ...account, id: "n1", client, name });
  const a = await useApp.getState().addAccount("codex", "Work", "#fff", false);
  expect(calls.accountsAdd[0]).toEqual(["codex", "Work", "#fff", false]);
  expect(a?.client).toBe("codex");
});

test("screen switch", () => {
  expect(useApp.getState().screen).toBe("work");
  useApp.getState().setScreen("review");
  expect(useApp.getState().screen).toBe("review");
});

test("a missing CLI leaves the account status unknown without an error", async () => {
  impl.accountsStatus = () => Promise.reject({ code: "cli.missing", message: "" });
  useApp.setState({ accounts: [{ ...account, client: "codex" }], error: null });
  await useApp.getState().refreshAccount("a1");
  expect(useApp.getState().status.a1).toBe("unknown");
  expect(useApp.getState().error).toBeNull();
});

/** A queued prompt in session `sessionId`. */
const queued = (sessionId: string) => ({
  id: "q1",
  sessionId,
  prompt: "add tests",
  runAfter: 0,
  window: "five_hour" as const,
  originDevice: null,
  handedTo: null,
  lastActivityAt: null,
  createdAt: 0,
});

test("sendQueued sends into the same chat, then drops the item and notifies", async () => {
  impl.queueClaim = () => true;
  await useApp.getState().load();
  await useApp.getState().sendQueued(queued("s1"));
  expect(calls.sessionsSend?.[0]?.slice(0, 2)).toEqual(["s1", "add tests"]);
  expect(calls.queueRemove).toEqual([["q1"]]);
  expect(calls.notify).toHaveLength(1);
});

test("sendQueued does nothing when another device won the claim", async () => {
  impl.queueClaim = () => false;
  await useApp.getState().load();
  await useApp.getState().sendQueued(queued("s1"));
  expect(calls.sessionsSend).toBeUndefined();
  expect(calls.queueRemove).toBeUndefined();
});

test("sendQueued continues another device's chat here, summary first", async () => {
  impl.sessionsList = () => [session("s1", { originDevice: "d2" })];
  impl.queueClaim = () => true;
  impl.sessionsContinueHere = () => ({ session: session("new"), text: "summary" });
  await useApp.getState().load();
  await useApp.getState().sendQueued(queued("s1"));
  expect(calls.sessionsContinueHere).toEqual([["s1", "a1"]]);
  expect(calls.sessionsSend?.[0]?.slice(0, 2)).toEqual(["new", "summary\n\nadd tests"]);
  expect(calls.queueRemove).toEqual([["q1"]]);
});

test("sendQueued twice at once sends the item once", async () => {
  impl.queueClaim = () => true;
  await useApp.getState().load();
  await Promise.all([
    useApp.getState().sendQueued(queued("s1")),
    useApp.getState().sendQueued(queued("s1")),
  ]);
  expect(calls.sessionsSend).toHaveLength(1);
});

test("a failed queued send waits before retrying, and reuses the chat it made", async () => {
  impl.sessionsList = () => [session("s1", { originDevice: "d2" })];
  impl.queueClaim = () => true;
  impl.sessionsContinueHere = () => ({ session: session("new"), text: "summary" });
  impl.sessionsSend = () => Promise.reject({ code: "x", message: "limit" });
  await useApp.getState().load();
  await useApp.getState().sendQueued(queued("s1"));
  await useApp.getState().sendQueued(queued("s1"));
  expect(calls.sessionsSend).toHaveLength(1);
  // "Send now" retries at once, in the chat the first attempt made.
  await useApp.getState().sendQueued(queued("s1"), true);
  expect(calls.sessionsContinueHere).toHaveLength(1);
  expect(calls.sessionsSend?.[1]?.[0]).toBe("new");
});

test("queuing waits a minute past the reset", async () => {
  await useApp.getState().load();
  await useApp.getState().queuePrompt("s1", "later", "five_hour", 1_000_000);
  expect(calls.queueAdd).toEqual([["s1", "later", 1_060_000, "five_hour"]]);
});

test("a lost claim is remembered quietly and the runner leaves the item alone", async () => {
  impl.queueClaim = () => false;
  await useApp.getState().load();
  await useApp.getState().sendQueued(queued("s1"));
  expect(useApp.getState().queueRetry.q1?.lost).toBe(true);
  await useApp.getState().sendQueued(queued("s1"));
  expect(calls.queueClaim).toHaveLength(1);
});

test("a claim that can't reach the server shows no error for the runner, but does for Send now", async () => {
  impl.queueClaim = () => Promise.reject({ code: "sync.network", message: "offline" });
  await useApp.getState().load();
  await useApp.getState().sendQueued(queued("s1"));
  expect(useApp.getState().error).toBeNull();
  await useApp.getState().sendQueued(queued("s1"), true);
  expect(useApp.getState().error).toEqual({ code: "sync.network", message: "offline" });
});

/** A one-chunk diff of `path`. */
const fileDiff = (path: string, kept = false) => ({
  path,
  binary: false,
  untracked: false,
  hunks: [
    {
      header: "@@ -1 +1 @@",
      lines: [{ kind: "+", old: null, new: 1, text: "x" }],
      kept,
      patch: "P",
    },
  ],
});

test("openReview shows the review screen with the file's chunks", async () => {
  impl.reviewDiff = (_t: unknown, path: unknown) => fileDiff(path as string);
  await useApp.getState().load();
  await useApp.getState().openReview({ sessionId: "s1" }, "src/a.rs");
  const s = useApp.getState();
  expect(s.screen).toBe("review");
  expect(s.review?.path).toBe("src/a.rs");
  expect(s.review?.diff?.hunks).toHaveLength(1);
  expect(calls.reviewDiff).toEqual([[{ sessionId: "s1" }, "src/a.rs"]]);
});

test("keeping a chunk applies its patch and reloads the file", async () => {
  impl.reviewDiff = (_t: unknown, path: unknown) => fileDiff(path as string);
  await useApp.getState().load();
  await useApp.getState().openReview({ sessionId: "s1" }, "src/a.rs");
  impl.reviewDiff = (_t: unknown, path: unknown) => fileDiff(path as string, true);
  await useApp.getState().reviewChunk("P", "keep");
  expect(calls.reviewApply).toEqual([[{ sessionId: "s1" }, "P", "keep"]]);
  expect(useApp.getState().review?.diff?.hunks[0].kept).toBe(true);
});

test("sending review comments makes one prompt for the chat and clears them", async () => {
  impl.reviewDiff = (_t: unknown, path: unknown) => fileDiff(path as string);
  await useApp.getState().load();
  await useApp.getState().openReview({ sessionId: "s1" }, "src/a.rs");
  useApp
    .getState()
    .addComment({ path: "src/a.rs", line: 3, code: "let t = 1;", text: "Use a const" });
  useApp.getState().addComment({ path: "src/b.rs", line: 9, code: "x()", text: "Why?" });
  await useApp.getState().sendComments();
  const [sessionId, prompt] = calls.sessionsSend?.[0] ?? [];
  expect(sessionId).toBe("s1");
  expect(prompt).toContain("src/a.rs:3");
  expect(prompt).toContain("let t = 1;");
  expect(prompt).toContain("Use a const");
  expect(prompt).toContain("src/b.rs:9");
  expect(useApp.getState().reviewComments["s:s1"] ?? []).toEqual([]);
});

/** The project folder mid-merge, with one conflicted file. */
const conflicted = () =>
  status({
    merging: "nexum/x",
    files: [{ path: "a.txt", code: "U", staged: true, unstaged: true }],
  });
const conflictFileOf = (path: string) => ({
  path,
  segments: [{ kind: "conflict", ours: ["main"], base: ["b"], theirs: ["x"] }],
});

test("a worktree merge that stops on conflicts opens Review on the project folder", async () => {
  await useApp.getState().load();
  impl.gitMergeWorktree = () => true;
  impl.gitStatus = conflicted;
  impl.conflictFile = (_t: unknown, path: unknown) => conflictFileOf(path as string);
  await useApp.getState().mergeWorktree("s1");
  const s = useApp.getState();
  expect(calls.gitMergeWorktree).toEqual([["s1"]]);
  expect(s.screen).toBe("review");
  expect(s.review?.target).toEqual({ projectId: "p1" });
  expect(s.review?.path).toBe("a.txt");
  expect(s.review?.conflict?.segments).toHaveLength(1);
  expect(calls.reviewDiff).toBeUndefined();
});

test("resolving a conflict and finishing the merge", async () => {
  await useApp.getState().load();
  impl.gitStatus = conflicted;
  impl.conflictFile = (_t: unknown, path: unknown) => conflictFileOf(path as string);
  await useApp.getState().openReview({ projectId: "p1" });
  await useApp.getState().resolveConflict(0, "theirs");
  // The sides on screen go along, so a conflict that changed meanwhile is refused.
  expect(calls.conflictResolve).toEqual([
    [{ projectId: "p1" }, "a.txt", 0, [["main"], ["x"]], "theirs"],
  ]);
  await useApp.getState().markResolved();
  expect(calls.conflictMarkResolved).toEqual([[{ projectId: "p1" }, "a.txt"]]);
  await useApp.getState().endMerge({ projectId: "p1" }, false);
  expect(calls.gitMergeEnd).toEqual([[{ projectId: "p1" }, false]]);
  expect(useApp.getState().screen).toBe("work");
});

test("opening a PR keeps its link for the session", async () => {
  await useApp.getState().load();
  impl.gitOpenPr = () => "https://github.com/o/r/pull/7";
  await useApp.getState().openPr("s1");
  expect(useApp.getState().prUrls.s1).toBe("https://github.com/o/r/pull/7");
});

test("a second landing action while one runs for the session does nothing", async () => {
  await useApp.getState().load();
  let finish: (url: string) => void = () => {};
  impl.gitOpenPr = () => new Promise<string>((resolve) => (finish = resolve));
  const first = useApp.getState().openPr("s1");
  expect(useApp.getState().landing.s1).toBe("pr");
  await useApp.getState().openPr("s1");
  await useApp.getState().mergeWorktree("s1");
  finish("https://github.com/o/r/pull/7");
  await first;
  expect(calls.gitOpenPr).toEqual([["s1"]]);
  expect(calls.gitMergeWorktree).toBeUndefined();
  expect(useApp.getState().landing.s1).toBeUndefined();
});

test("Review on a folder mid-merge starts on the first conflicted file", async () => {
  await useApp.getState().load();
  impl.gitStatus = () =>
    status({
      merging: "nexum/x",
      files: [
        { path: "clean.txt", code: "A", staged: true, unstaged: false },
        { path: "a.txt", code: "U", staged: true, unstaged: true },
      ],
    });
  impl.conflictFile = (_t: unknown, path: unknown) => conflictFileOf(path as string);
  await useApp.getState().openReview({ projectId: "p1" });
  expect(useApp.getState().review?.path).toBe("a.txt");
});

test("updateAccount saves the icon", async () => {
  await useApp.getState().load();
  await useApp.getState().updateAccount("a1", "Work", "#d97757", "★");
  expect(calls.accountsUpdate).toEqual([["a1", "Work", "#d97757", "★"]]);
  expect(useApp.getState().accounts[0].icon).toBe("★");
});

test("handOff opens the new chat with the summary and marks the old one", async () => {
  impl.sessionsHandOff = () => ({ session: session("new", { accountId: "a2" }), text: "summary" });
  await useApp.getState().load();
  impl.sessionsList = () => [session("s1", { handedTo: "new" }), session("s2"), session("new")];
  await useApp.getState().handOff("s1", "a2");
  const s = useApp.getState();
  expect(calls.sessionsHandOff).toEqual([["s1", "a2"]]);
  expect(s.prefill.new).toBe("summary");
  expect(focusedContent(s)).toEqual({ kind: "session", id: "new", view: "chat" });
  expect(s.sessions.p1.find((x) => x.id === "s1")?.handedTo).toBe("new");
  expect(s.continuing).toBeNull();
});

test("handOff with a model sets it on the new chat", async () => {
  impl.sessionsHandOff = () => ({ session: session("new", { accountId: "a2" }), text: "summary" });
  await useApp.getState().load();
  await useApp.getState().handOff("s1", "a2", "gpt-5.6");
  expect(calls.sessionsSetOptions?.[calls.sessionsSetOptions.length - 1]?.slice(0, 2)).toEqual([
    "new",
    "gpt-5.6",
  ]);
});

test("forkSession opens the fork; only a chat without a Claude conversation is briefed", async () => {
  impl.sessionsList = () => [session("s1", { cliSessionId: "c-1" }), session("s2")];
  impl.sessionsFork = () => session("f1", { title: "s1 (fork)" });
  impl.sessionsSideContext = () => "summary";
  await useApp.getState().load();
  await useApp.getState().forkSession("s1");
  expect(focusedContent(useApp.getState())).toEqual({ kind: "session", id: "f1", view: "chat" });
  expect(calls.sessionsSideContext).toBeUndefined();
  impl.sessionsFork = () => session("f2");
  await useApp.getState().forkSession("s2");
  expect(calls.sessionsSideContext).toEqual([["f2", "a1"]]);
  expect(useApp.getState().prefill.f2).toBe("summary");
});

test("deleteSection reloads the sections and the chats it held", async () => {
  await useApp.getState().load();
  const before = calls.sessionsList.length;
  await useApp.getState().deleteSection("p1", "sec1");
  expect(calls.sectionsDelete).toEqual([["sec1"]]);
  expect(calls.sessionsList.length).toBe(before + 1);
});

test("a reply that ends out of sight marks the chat unread; opening it reads it", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().send({ sessionId: "s1" }, "hi");
  await useApp.getState().open({ kind: "session", id: "s2", view: "chat" });
  channels[0].onmessage({ type: "turn_end", cost_usd: null, is_error: false });
  await flush();
  expect(calls.sessionsUpdate).toEqual([["s1", { unread: true }]]);
  impl.sessionsList = () => [session("s1", { unread: true }), session("s2")];
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  expect(calls.sessionsUpdate[calls.sessionsUpdate.length - 1]).toEqual(["s1", { unread: false }]);
});

test("a reply that ends in the chat on screen leaves it read", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().send({ sessionId: "s1" }, "hi");
  channels[0].onmessage({ type: "turn_end", cost_usd: null, is_error: false });
  await flush();
  expect(calls.sessionsUpdate).toBeUndefined();
});

test("deleting a chat empties the pane that showed it", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().deleteSession("s1", false);
  expect(calls.sessionsDelete).toEqual([["s1", false]]);
  expect(focusedContent(useApp.getState())).toBeNull();
});

test("removing a project forgets it and its chats", async () => {
  await useApp.getState().load();
  await useApp.getState().removeProject("p1");
  const s = useApp.getState();
  expect(calls.projectsRemove).toEqual([["p1"]]);
  expect(s.projects.find((p) => p.id === "p1")).toBeUndefined();
  expect(s.sessions.p1).toBeUndefined();
});

test("startCompare opens two new chats side by side and sends to both", async () => {
  const made = [session("c1"), session("c2", { accountId: "a2" })];
  impl.sessionsCreate = () => made.shift();
  impl.accountsList = () => [account, { ...account, id: "a2", client: "codex" }];
  await useApp.getState().load();
  expect(await useApp.getState().startCompare("p1", ["a1", "a2"], "Add rate limiting")).toBe(true);
  const s = useApp.getState();
  expect(calls.sessionsCreate?.map((c) => (c[0] as { accountId: string }).accountId)).toEqual([
    "a1",
    "a2",
  ]);
  expect((calls.sessionsCreate?.[0]?.[0] as { title: string }).title).toBe("Add rate limiting");
  expect(s.layouts.p1.kind).toBe("two");
  expect(s.layouts.p1.panes).toEqual([
    { kind: "session", id: "c1", view: "chat" },
    { kind: "session", id: "c2", view: "chat" },
  ]);
  expect(s.compare).toEqual({ projectId: "p1", ids: ["c1", "c2"] });
  expect(calls.sessionsSend?.map((c) => c.slice(0, 2))).toEqual([
    ["c1", "Add rate limiting"],
    ["c2", "Add rate limiting"],
  ]);
});

test("sendBoth and stopBoth reach both compared chats; closeCompare ends it", async () => {
  await useApp.getState().load();
  useApp.setState({ compare: { projectId: "p1", ids: ["s1", "s2"] } });
  await useApp.getState().sendBoth("again");
  expect(calls.sessionsSend?.map((c) => c.slice(0, 2))).toEqual([
    ["s1", "again"],
    ["s2", "again"],
  ]);
  await useApp.getState().stopBoth();
  expect(calls.sessionsStop).toEqual([["s1"], ["s2"]]);
  useApp.getState().closeCompare();
  expect(useApp.getState().compare).toBeNull();
});

test("the compare bar shows only while both compared chats are on screen", async () => {
  await useApp.getState().load();
  const pane = (id: string) => ({ kind: "session" as const, id, view: "chat" as const });
  useApp.setState({
    compare: { projectId: "p1", ids: ["s1", "s2"] },
    activeProject: "p1",
    layouts: { p1: { kind: "two", panes: [pane("s1"), pane("s2")], focus: 0 } },
  });
  expect(compareOpen(useApp.getState())).toBe(true);
  useApp.setState({ layouts: { p1: { kind: "two", panes: [pane("s1"), null], focus: 0 } } });
  expect(compareOpen(useApp.getState())).toBe(false);
});

test("startCompare keeps the first chat in the list when the second can't be made", async () => {
  const made: (Session | Promise<never>)[] = [
    session("c1"),
    Promise.reject({ code: "x", message: "no" }),
  ];
  impl.sessionsCreate = () => made.shift();
  impl.accountsList = () => [account, { ...account, id: "a2" }];
  await useApp.getState().load();
  impl.sessionsList = () => [session("s1"), session("s2"), session("c1")];
  expect(await useApp.getState().startCompare("p1", ["a1", "a2"], "go")).toBe(false);
  expect(useApp.getState().sessions.p1.map((x) => x.id)).toContain("c1");
  expect(useApp.getState().compare).toBeNull();
});

test("the CLI's command list is kept per account from its start-up event", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().send({ sessionId: "s1" }, "hi");
  channels[0].onmessage({
    type: "session_started",
    cli_session_id: "c",
    model: null,
    commands: ["recap", "sp:go"],
    skills: ["sp:go"],
  });
  const account = Object.values(useApp.getState().sessions)
    .flat()
    .find((x) => x.id === "s1")?.accountId;
  expect(useApp.getState().cliCommands[account!]).toEqual({
    names: ["recap", "sp:go"],
    skills: ["sp:go"],
  });
});

test("the models and modes an OpenCode CLI offers are kept per account", async () => {
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().send({ sessionId: "s1" }, "hi");
  channels[0].onmessage({
    type: "session_started",
    cli_session_id: "c",
    model: "opencode/big-pickle",
    commands: [],
    skills: [],
    models: ["opencode/big-pickle", "opencode/beam-free"],
    modes: ["build", "plan"],
  });
  const account = Object.values(useApp.getState().sessions)
    .flat()
    .find((x) => x.id === "s1")?.accountId;
  expect(useApp.getState().cliOptions[account!]).toEqual({
    models: ["opencode/big-pickle", "opencode/beam-free"],
    modes: ["build", "plan"],
  });
});

test("the command list also comes from a session's stored history", async () => {
  impl.sessionsMessages = () => [
    {
      seq: 1,
      role: "system",
      event: {
        type: "session_started",
        cli_session_id: "c",
        model: null,
        commands: ["recap"],
        skills: [],
      },
      createdAt: 1,
    },
  ];
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  const account = Object.values(useApp.getState().sessions)
    .flat()
    .find((x) => x.id === "s1")?.accountId;
  expect(useApp.getState().cliCommands[account!]).toEqual({ names: ["recap"], skills: [] });
});

/** Opens s1 and sends, so channel 0 carries s1's live events. */
async function liveS1() {
  localStorage.clear();
  await useApp.getState().load();
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  await useApp.getState().send({ sessionId: "s1" }, "hi");
  delete calls.notify;
}

test("a permission request notifies after a moment, unless it was answered automatically", async () => {
  await liveS1();
  vi.useFakeTimers();
  try {
    channels[0].onmessage({ type: "permission_request", id: "r1", tool: "Bash", input: {} });
    channels[0].onmessage({ type: "permission_request", id: "r2", tool: "Edit", input: {} });
    channels[0].onmessage({
      type: "permission_answered",
      id: "r2",
      decision: "allow",
      automatic: true,
    });
    await vi.advanceTimersByTimeAsync(2000);
  } finally {
    vi.useRealTimers();
  }
  expect(calls.notify).toHaveLength(1);
  expect(calls.notify[0][0]).toContain("Work");
  expect(calls.notify[0][1]).toContain("Bash");
});

test("a failed turn notifies as a failure, not as a reply", async () => {
  await liveS1();
  channels[0].onmessage({ type: "turn_end", cost_usd: null, is_error: true });
  await flush();
  expect(calls.notify).toHaveLength(1);
  expect(calls.notify[0][0]).toBe(i18n.t("notify.failedTitle", { account: "Work" }));
});

test("a limit at 100% notifies once per window", async () => {
  await liveS1();
  const usage: AgentEvent = {
    type: "usage",
    five_hour_pct: 100,
    five_hour_resets_at: null,
    seven_day_pct: 10,
    seven_day_resets_at: null,
  };
  channels[0].onmessage(usage);
  channels[0].onmessage(usage);
  expect(calls.notify).toHaveLength(1);
  expect(calls.notify[0][0]).toBe(i18n.t("notify.limitTitle", { account: "Work" }));
});

test("a saved command that exits notifies with its exit code; a closed shell doesn't", async () => {
  impl.commandsList = () => [{ id: "c1", projectId: "p1", command: "bun run test", createdAt: 1 }];
  await liveS1();
  term.listener("command:c1", false, 1);
  term.listener("terminal:t9", false, undefined);
  expect(calls.notify).toHaveLength(1);
  expect(calls.notify[0][1]).toContain("bun run test");
  expect(calls.notify[0][1]).toContain("1");
});

test("a turn that fails right after a limit is reached sends one notification, not two", async () => {
  await liveS1();
  channels[0].onmessage({
    type: "usage",
    five_hour_pct: 100,
    five_hour_resets_at: "1900000000",
    seven_day_pct: 10,
    seven_day_resets_at: null,
  });
  channels[0].onmessage({ type: "turn_end", cost_usd: null, is_error: true });
  expect(calls.notify).toHaveLength(1);
});

test("a permission request whose turn ended before the delay doesn't notify", async () => {
  await liveS1();
  vi.useFakeTimers();
  try {
    channels[0].onmessage({ type: "permission_request", id: "r1", tool: "Bash", input: {} });
    channels[0].onmessage({ type: "turn_end", cost_usd: null, is_error: false });
    delete calls.notify; // the "Reply ready" one
    await vi.advanceTimersByTimeAsync(2000);
  } finally {
    vi.useRealTimers();
  }
  expect(calls.notify).toBeUndefined();
});

test("opening a session from the sidebar leaves the Review screen", async () => {
  await useApp.getState().load();
  useApp.getState().setScreen("review");
  await useApp.getState().open({ kind: "session", id: "s1", view: "chat" });
  expect(useApp.getState().screen).toBe("work");
});

test("send passes attachments to the backend", async () => {
  await useApp.getState().load();
  await useApp.getState().send({ sessionId: "s1" }, "look", [{ path: "/x/a.png" }]);
  expect(calls.sessionsSend[0].slice(0, 3)).toEqual(["s1", "look", [{ path: "/x/a.png" }]]);
});

test("opening a search hit opens the chat and asks it to jump to that message", async () => {
  await useApp.getState().load();
  await useApp.getState().openAt("s1", 4);
  expect(focusedContent(useApp.getState())).toEqual({ kind: "session", id: "s1", view: "chat" });
  // Message 4 is the fourth stored event: index 3.
  expect(useApp.getState().jump).toEqual({ sessionId: "s1", index: 3 });
  useApp.getState().clearJump();
  expect(useApp.getState().jump).toBeNull();
});

test("session events from the phone land in that session's chat", async () => {
  await useApp.getState().load();
  listeners.get("session://event")?.({
    payload: { sessionId: "s1", event: { type: "user_message", text: "from the phone" } },
  });
  const events = useApp.getState().events["s1"] ?? [];
  expect(events.map((e) => e.event)).toContainEqual({
    type: "user_message",
    text: "from the phone",
  });
});

/** A team of sessions t1–t3 in project p1. */
const team = {
  id: "team1",
  projectId: "p1",
  name: "Voice input",
  auto: false,
  maxRounds: 3,
  reviews: 0,
  createdAt: 1,
  agents: [
    { role: "planner" as const, sessionId: "t1" },
    { role: "builder" as const, sessionId: "t2" },
    { role: "reviewer" as const, sessionId: "t3" },
  ],
  handovers: [],
};

test("a new team opens its three agents side by side, the Planner focused", async () => {
  await useApp.getState().load();
  impl.teamCreate = () => team;
  impl.teamsList = () => [team];
  const made = await useApp.getState().createTeam({
    projectId: "p1",
    name: "Voice input",
    agents: [],
    auto: false,
    maxRounds: 3,
  });
  expect(made).toBe(true);
  const l = useApp.getState().layouts["p1"];
  expect(l.kind).toBe("three");
  expect(l.panes).toEqual(["t1", "t2", "t3"].map((id) => ({ kind: "session", id, view: "chat" })));
  expect(l.focus).toBe(0);
  expect(useApp.getState().teams["p1"]).toEqual([team]);
});

test("a team change from the backend reloads the teams", async () => {
  await useApp.getState().load();
  impl.teamsList = () => [{ ...team, reviews: 1 }];
  listeners.get("team://changed")?.({ payload: null });
  await vi.waitFor(() => expect(useApp.getState().teams["p1"]?.[0]?.reviews).toBe(1));
});

test("a background limits reading reloads that account's usage", async () => {
  await useApp.getState().load();
  impl.usageLatest = () => ({ ts: 2, status: "probe", usage: { fiveHourPct: 55 }, costUsd: null });
  listeners.get("usage://updated")?.({ payload: "a1" });
  await vi.waitFor(() => expect(useApp.getState().usage.a1?.status).toBe("probe"));
});

/** The active project's tabs as kinds, and the active tab's kind. */
const tabKinds = () => (useApp.getState().panelTabs.p1?.tabs ?? []).map((t) => t.kind);
const activeTab = () => {
  const p = useApp.getState().panelTabs.p1;
  return p?.tabs.find((t) => t.id === p.active);
};

test("a file click opens a preview tab, and reuses it when that file is open", () => {
  useApp.setState({ activeProject: "p1", rightPanel: false, screen: "work" });
  useApp.getState().openPreview({ sessionId: "s1" }, "src/a.rs");
  const s = useApp.getState();
  expect(s.screen).toBe("work");
  expect(s.rightPanel).toBe(true);
  expect(activeTab()).toMatchObject({
    kind: "preview",
    target: { sessionId: "s1" },
    path: "src/a.rs",
  });
  const first = activeTab()!.id;
  useApp.getState().openPreview({ sessionId: "s1" }, "src/b.rs");
  expect(tabKinds()).toEqual(["changes", "preview", "preview"]);
  useApp.getState().openPreview({ sessionId: "s1" }, "src/a.rs");
  expect(activeTab()!.id).toBe(first);
  expect(tabKinds()).toHaveLength(3);
});

test("a shortcut switches to an open tab of its kind, else opens one; a repeat closes the panel", () => {
  useApp.setState({ activeProject: "p1", rightPanel: false });
  useApp.getState().panelShortcut("changes");
  // The project's first tab is Changes already.
  expect(useApp.getState().rightPanel).toBe(true);
  expect(tabKinds()).toEqual(["changes"]);
  useApp.getState().panelShortcut("files");
  expect(tabKinds()).toEqual(["changes", "files"]);
  expect(activeTab()!.kind).toBe("files");
  useApp.getState().panelShortcut("changes");
  expect(activeTab()!.kind).toBe("changes");
  expect(tabKinds()).toEqual(["changes", "files"]);
  useApp.getState().panelShortcut("changes");
  expect(useApp.getState().rightPanel).toBe(false);
  // From a menu tab (all closed but one menu), the shortcut fills it.
  const p1 = useApp.getState().panelTabs.p1;
  useApp.setState({
    panelTabs: { p1: { tabs: [...p1.tabs, { id: "m", kind: "menu" }], active: "m" } },
  });
  useApp.getState().panelShortcut("terminal");
  expect(tabKinds()).toEqual(["changes", "files", "terminal"]);
  expect(useApp.getState().rightPanel).toBe(true);
});

test("showChanges switches to the Changes tab, opening one if it was closed", () => {
  useApp.setState({ activeProject: "p1", rightPanel: false });
  useApp.getState().panelShortcut("files");
  useApp.getState().showChanges();
  expect(activeTab()!.kind).toBe("changes");
  useApp.getState().closePanelTab(activeTab()!.id);
  useApp.getState().showChanges();
  expect(tabKinds()).toEqual(["files", "changes"]);
  expect(useApp.getState().rightPanel).toBe(true);
});

test("tabs are kept per project, and come back after a reload without missing projects", async () => {
  localStorage.clear();
  await useApp.getState().load();
  useApp.setState({ activeProject: "p1" });
  useApp.getState().openPanelItem("browser");
  useApp.setState({ activeProject: "p2" });
  useApp.getState().openPanelItem("files");
  expect(tabKinds()).toEqual(["changes", "browser"]);
  expect(useApp.getState().panelTabs.p2.tabs.map((t) => t.kind)).toEqual(["changes", "files"]);
  const saved = useApp.getState().panelTabs.p1;
  // A restart: the store starts over and loads; p2 no longer exists.
  useApp.setState({ ...initialState, panelTabs: {} });
  await useApp.getState().load();
  expect(useApp.getState().panelTabs).toEqual({ p1: saved });
});

test("each Terminal tab has its own shell, and closing the tab ends it", async () => {
  useApp.setState({ activeProject: "p1" });
  useApp.getState().openPanelItem("terminal");
  const a = activeTab()!.id;
  useApp.getState().openPanelItem("terminal");
  const b = activeTab()!.id;
  await useApp.getState().startPanelShell({ projectId: "p1" }, a);
  await useApp.getState().startPanelShell({ projectId: "p1" }, b);
  expect(term.started).toEqual([`panel:p:p1:${a}`, `panel:p:p1:${b}`]);
  expect(calls.ptyOpenShell?.[0]?.[0]).toEqual({ projectId: "p1" });
  useApp.getState().closePanelTab(a);
  await flush();
  expect(term.killed).toEqual([`panel:p:p1:${a}`]);
  expect(term.live.has(`panel:p:p1:${b}`)).toBe(true);
});

/** The side chat the Side chat tab shows now, by id (null: a blank one). */
const shownSide = () => {
  const st = useApp.getState();
  return shownSideChat(st, sideKey(st)!)?.id ?? null;
};
/** A session pane. */
const chatPane = (id: string) => ({ kind: "session" as const, id, view: "chat" as const });

test("a first side message makes a Plan-mode session linked to the focused chat, on the picked account", async () => {
  impl.accountsList = () => [account, { ...account, id: "a2", name: "Home" }];
  await useApp.getState().load();
  await useApp.getState().open(chatPane("s1"));
  expect(shownSide()).toBeNull();
  impl.sessionsCreate = () => session("side", { parentSessionId: "s1", accountId: "a2" });
  const ok = await useApp
    .getState()
    .sendSide("s1", { accountId: "a2", model: null, effort: null, permissionMode: "plan" }, "Why?");
  expect(ok).toBe(true);
  expect(calls.sessionsCreate[0][0]).toMatchObject({
    projectId: "p1",
    accountId: "a2",
    permissionMode: "plan",
    parentSessionId: "s1",
    useWorktree: false,
  });
  expect(calls.sessionsSend[0].slice(0, 2)).toEqual(["side", "Why?"]);
  expect(shownSide()).toBe("side");
  // The main chat's pane still shows the main chat.
  expect(focusedContent(useApp.getState())).toEqual(chatPane("s1"));
});

test("the side chat follows the focused chat; New side chat starts a blank one", async () => {
  impl.sessionsList = () => [
    session("s1"),
    session("s2"),
    session("old", { parentSessionId: "s1" }),
    session("x1", { parentSessionId: "s1" }),
    session("x2", { parentSessionId: "s2" }),
  ];
  await useApp.getState().load();
  useApp.setState({
    activeProject: "p1",
    layouts: { p1: { kind: "two", panes: [chatPane("s1"), chatPane("s2")], focus: 0 } },
  });
  // The newest side chat of the focused chat.
  expect(shownSide()).toBe("x1");
  useApp.getState().focusPane(1);
  expect(shownSide()).toBe("x2");
  useApp.getState().newSideChat("s2");
  expect(shownSide()).toBeNull();
  useApp.getState().focusPane(0);
  expect(shownSide()).toBe("x1");
  // A draft pane has the project as its key.
  useApp.setState({
    layouts: { p1: { kind: "single", panes: [{ kind: "draft", projectId: "p1" }], focus: 0 } },
  });
  expect(sideKey(useApp.getState())).toBe("p:p1");
});

test("opening a side chat (from search) shows it in its main chat's panel", async () => {
  impl.sessionsList = () => [
    session("s1"),
    session("s2"),
    session("x1", { parentSessionId: "s1" }),
  ];
  await useApp.getState().load();
  useApp.setState({ rightPanel: false });
  await useApp.getState().openAt("x1", 3);
  const st = useApp.getState();
  expect(focusedContent(st)).toEqual(chatPane("s1"));
  expect(st.rightPanel).toBe(true);
  expect(activeTab()!.kind).toBe("sidechat");
  expect(shownSide()).toBe("x1");
});

test("Open as chat clears the link and puts the side chat in a free pane", async () => {
  impl.sessionsList = () => [
    session("s1"),
    session("s2"),
    session("x1", { parentSessionId: "s1" }),
  ];
  await useApp.getState().load();
  useApp.setState({
    activeProject: "p1",
    layouts: { p1: { kind: "two", panes: [chatPane("s1"), null], focus: 0 } },
  });
  impl.sessionsList = () => [session("s1"), session("s2"), session("x1")];
  await useApp.getState().openAsChat("x1");
  expect(calls.sessionsOpenAsChat[0]).toEqual(["x1"]);
  expect(useApp.getState().layouts.p1.panes).toEqual([chatPane("s1"), chatPane("x1")]);
  useApp.getState().focusPane(0);
  expect(shownSide()).toBeNull();
});

test("Open as chat with no free pane adds a pane, keeping the main chat on screen", async () => {
  impl.sessionsList = () => [session("s1"), session("x1", { parentSessionId: "s1" })];
  await useApp.getState().load();
  useApp.setState({
    activeProject: "p1",
    layouts: { p1: { kind: "single", panes: [chatPane("s1")], focus: 0 } },
  });
  impl.sessionsList = () => [session("s1"), session("x1")];
  await useApp.getState().openAsChat("x1");
  const l = useApp.getState().layouts.p1;
  expect(l.kind).toBe("two");
  expect(l.panes).toEqual([chatPane("s1"), chatPane("x1")]);
});

test("Ask about this chat returns the summary and sends nothing", async () => {
  await useApp.getState().load();
  impl.sessionsSideContext = () => "Context from the main chat:\n\nIt fixes the rail.";
  const text = await useApp.getState().sideContext("s1", "a1");
  expect(text).toBe("Context from the main chat:\n\nIt fixes the rail.");
  expect(calls.sessionsSideContext[0]).toEqual(["s1", "a1"]);
  expect(calls.sessionsSend).toBeUndefined();
});

test("the Side chat shortcut opens or switches to its tab, and never closes the panel", () => {
  useApp.setState({ activeProject: "p1", rightPanel: false });
  useApp.getState().panelShortcut("sidechat");
  expect(useApp.getState().rightPanel).toBe(true);
  expect(activeTab()!.kind).toBe("sidechat");
  useApp.getState().panelShortcut("sidechat");
  expect(useApp.getState().rightPanel).toBe(true);
  expect(tabKinds()).toEqual(["changes", "sidechat"]);
});

test("useAppQuiet skips redraws for text streaming in sessions it does not watch", () => {
  const text = (t: string) => [{ event: delta(t), at: 1 }];
  useApp.setState({ events: { s1: text("a"), s2: text("b") } });
  let renders = 0;
  renderHook(() => {
    renders++;
    return useAppQuiet(["s1"]);
  });
  const start = renders;
  // Another session's reply grows: no redraw.
  act(() => useApp.setState((s) => ({ events: { ...s.events, s2: text("bc") } })));
  expect(renders).toBe(start);
  // The watched session's reply grows, a new event arrives elsewhere, or other state changes: redraw.
  act(() => useApp.setState((s) => ({ events: { ...s.events, s1: text("ab") } })));
  expect(renders).toBe(start + 1);
  act(() =>
    useApp.setState((s) => ({
      events: { ...s.events, s2: [...s.events.s2, { event: delta("x"), at: 2 }] },
    })),
  );
  expect(renders).toBe(start + 2);
  act(() => useApp.setState({ continuing: "s2" }));
  expect(renders).toBe(start + 3);
});
