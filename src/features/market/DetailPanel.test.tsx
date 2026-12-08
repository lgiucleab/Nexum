/** Tests for the detail panel: install consent, results and the restart note. */
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Account, InstallFlow, MarketItem, RunResult, Session } from "../../lib/api";

/** Every marketRun call, and what the next ones return (first in, first out). */
const runs: unknown[][] = [];
/** Every marketDetails call. */
const details: unknown[][] = [];
let replies: RunResult[][] = [];
vi.mock("../../lib/api", () => ({
  marketRun: async (...args: unknown[]) => {
    runs.push(args);
    return replies.shift() ?? [];
  },
  marketItems: async () => ({ items: [], total: 0, catalog: null, cliMissing: false }),
  marketDetails: async (...args: unknown[]) => {
    details.push(args);
    return { item, installFlow: "direct" };
  },
}));

await import("../../i18n");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { initialState, useApp } = await import("../../stores/app");
const { initialMarket, useMarket } = await import("../../stores/market");
const { DetailPanel } = await import("./DetailPanel");

/** Renders inside the tooltip provider, as the app does. */
const render = (ui: React.ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);

const acct = (id: string, name: string): Account => ({
  id,
  client: "claude",
  name,
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
});
const accounts = [acct("a1", "Work"), acct("a2", "Personal")];
const item: MarketItem = {
  id: "tool@market",
  name: "tool",
  description: "A tool.",
  kinds: { plugin: true, skill: false, connector: false },
  source: "market",
  version: "1.0.0",
  author: null,
  hooks: false,
  setup: false,
  popularity: null,
  updated: null,
  url: null,
  installed: false,
  enabled: null,
  verbs: ["install"],
};
const ok = (accountId: string): RunResult => ({
  accountId,
  ok: true,
  message: "",
  shownCommand: null,
});
/** A result asking to confirm `command`, whose hash is `sha`. */
const asks = (accountId: string, command: string, sha: string): RunResult => ({
  accountId,
  ok: false,
  message: "needs confirmation",
  shownCommand: { command, mode: null, sha256: sha },
});

/** Shows the panel for `item` with `flow`; `sessions` feed the restart note. */
function show(flow: InstallFlow = "direct", sessions: Session[] = [], all = false) {
  useApp.setState({ ...initialState, ready: "ok", accounts, sessions: { p1: sessions } });
  useMarket.setState({
    ...initialMarket,
    accountByClient: { claude: "a1" },
    allAccounts: all,
    selected: { item, installFlow: flow },
  });
  render(<DetailPanel onTerminal={() => {}} />);
}

beforeEach(() => {
  runs.length = 0;
  details.length = 0;
  replies = [];
});

test("confirm-command install sends the shown command", async () => {
  replies = [[asks("a1", "npm run setup", "abc")], [ok("a1")]];
  show();
  fireEvent.click(screen.getByRole("button", { name: "Install" }));
  expect(await screen.findByText("npm run setup")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Run and install" }));
  await vi.waitFor(() => expect(runs).toHaveLength(2));
  expect(runs[1]).toEqual([["a1"], { kind: "install", id: "tool@market", accept: "abc" }]);
});

test("cancel in consent runs nothing", async () => {
  replies = [[asks("a1", "npm run setup", "abc")]];
  show();
  fireEvent.click(screen.getByRole("button", { name: "Install" }));
  await screen.findByText("npm run setup");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(runs).toHaveLength(1);
  expect(screen.queryByText("npm run setup")).toBeNull();
});

test("warn flow shows the npm warning before installing", async () => {
  replies = [[ok("a1")]];
  show("warn");
  fireEvent.click(screen.getByRole("button", { name: "Install" }));
  expect(screen.getByText(/npm packages run code/)).toBeInTheDocument();
  expect(runs).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Install anyway" }));
  await vi.waitFor(() => expect(runs).toHaveLength(1));
  expect(runs[0][1]).toEqual({ kind: "install", id: "tool@market", accept: null });
});

test("results bar lists each account", async () => {
  replies = [[ok("a1"), { accountId: "a2", ok: false, message: "not added", shownCommand: null }]];
  show("direct", [], true);
  fireEvent.click(screen.getByRole("button", { name: "Install in 2 accounts" }));
  expect(await screen.findByText("✓ Work")).toBeInTheDocument();
  expect(screen.getByText("✕ Personal: not added")).toBeInTheDocument();
});

test("restart note only for accounts with live sessions", async () => {
  const live = {
    id: "s1",
    projectId: "p1",
    accountId: "a2",
    status: "idle",
  } as Session;
  replies = [[ok("a1"), ok("a2")]];
  show("direct", [live], true);
  fireEvent.click(screen.getByRole("button", { name: "Install in 2 accounts" }));
  expect(
    await screen.findByText("Sessions using Personal load this after a restart."),
  ).toBeInTheDocument();
  expect(screen.queryByText("Sessions using Work load this after a restart.")).toBeNull();
});

test("command changed error shows the review message", async () => {
  replies = [[asks("a1", "npm run setup", "abc")], [asks("a1", "npm run other", "def")]];
  show();
  fireEvent.click(screen.getByRole("button", { name: "Install" }));
  await screen.findByText("npm run setup");
  fireEvent.click(screen.getByRole("button", { name: "Run and install" }));
  expect(await screen.findByText(/command changed since you reviewed it/)).toBeInTheDocument();
  expect(screen.getByText("npm run other")).toBeInTheDocument();
});

test("gemini asks for details again by the extension's url after a run", async () => {
  const ext = {
    ...item,
    id: "cloud-run",
    url: "https://github.com/x/cloud-run",
    verbs: ["uninstall" as const],
  };
  replies = [[ok("a1")]];
  useApp.setState({
    ...initialState,
    ready: "ok",
    accounts: [{ ...accounts[0], client: "gemini" }],
  });
  useMarket.setState({
    ...initialMarket,
    client: "gemini",
    accountByClient: { gemini: "a1" },
    selected: { item: ext, installFlow: "terminal" },
  });
  render(<DetailPanel onTerminal={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Uninstall" }));
  await vi.waitFor(() => expect(details).toHaveLength(1));
  expect(details[0][1]).toBe("https://github.com/x/cloud-run");
});
