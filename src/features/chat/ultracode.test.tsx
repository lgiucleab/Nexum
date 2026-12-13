/** Tests for Ultracode: the last effort stop turns a chat into an agent team, or toggles a team's auto mode. */
import { fireEvent, render as rtlRender, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import en from "../../i18n/en.json";
import type { Account, GitStatus, Session, Team } from "../../lib/api";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  teamCreate: vi.fn(),
  teamSetAuto: vi.fn(async () => {}),
  teamsList: vi.fn(async () => []),
}));
const api = await import("../../lib/api");
const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { ChatView } = await import("./ChatView");

const render = (ui: React.ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);
const acc = (id: string, client: Account["client"]): Account => ({
  id,
  client,
  name: id,
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
});
const repo: GitStatus = {
  branch: "main",
  upstream: null,
  ahead: 0,
  behind: 0,
  hasCommits: true,
  merging: null,
  files: [],
};
const session = (id: string, extra: Partial<Session> = {}): Session => ({
  id,
  projectId: "p1",
  accountId: "claude1",
  client: "claude",
  title: id,
  model: null,
  mode: "chat",
  worktreePath: null,
  branch: null,
  cliSessionId: null,
  status: "idle",
  createdAt: 1,
  effort: null,
  permissionMode: null,
  originDevice: null,
  handedTo: null,
  lastActivityAt: null,
  ...extra,
});
const team = (auto: boolean): Team => ({
  id: "team1",
  projectId: "p1",
  name: "Voice",
  auto,
  maxRounds: 3,
  reviews: 0,
  createdAt: 1,
  agents: [
    { role: "planner", sessionId: "t1" },
    { role: "builder", sessionId: "t2" },
    { role: "reviewer", sessionId: "t3" },
  ],
  handovers: [],
});
const setOptions = vi.fn(async () => {});

beforeEach(() => {
  vi.clearAllMocks();
  useApp.setState({
    ...initialState,
    activeProject: "p1",
    accounts: [acc("claude1", "claude"), acc("oc1", "open_code")],
    git: { "p:p1": repo },
    sessions: {
      p1: [
        session("s1"),
        session("s2", { accountId: "oc1", client: "open_code" }),
        session("t1", { effort: "max" }),
      ],
    },
    teams: {},
    refreshGit: async () => {},
    setOptions,
  });
});

/** The model button (the chats here run the CLI default model). */
const modelButton = () =>
  screen.getByRole("button", { name: new RegExp(`^${en.chat.options.defaultModel}`) });

/** Renders a chat, opens its effort slider and returns it. */
async function slider(id: string) {
  render(<ChatView content={{ kind: "session", id, view: "chat" }} compact={false} />);
  await userEvent.click(modelButton());
  await userEvent.click(screen.getByRole("menuitem", { name: /Effort/ }));
  return screen.getByRole("slider");
}

/** Commits the last stop (Ultracode) by keyboard. */
const toUltracode = (s: HTMLElement) => {
  s.focus();
  fireEvent.keyDown(s, { key: "End" });
};

test("ultracode in a chat opens prefilled team dialog", async () => {
  toUltracode(await slider("s1"));
  expect(await screen.findByText(en.teams.new.fromChat)).toBeInTheDocument();
  expect(screen.getByRole("switch")).toBeChecked();
  expect(screen.getByLabelText(en.teams.new.roundsLabel)).toHaveValue(3);
  expect(setOptions).not.toHaveBeenCalled();
});

test("ultracode cancel keeps the chat's effort and leaves a running reply alone", async () => {
  useApp.setState({
    sessions: { p1: [session("s1", { effort: "medium", status: "running" })] },
  });
  toUltracode(await slider("s1"));
  await userEvent.click(await screen.findByRole("button", { name: en.teams.new.cancel }));
  expect(api.teamCreate).not.toHaveBeenCalled();
  expect(setOptions).not.toHaveBeenCalled();
  expect(screen.queryByText(en.chat.confirmStop.title)).toBeNull();
  await userEvent.click(modelButton());
  await userEvent.click(screen.getByRole("menuitem", { name: /Effort/ }));
  expect(screen.getByRole("slider")).toHaveAttribute("aria-valuetext", "Medium");
});

test("opencode ultracode cancel returns to standard", async () => {
  toUltracode(await slider("s2"));
  await userEvent.click(await screen.findByRole("button", { name: en.teams.new.cancel }));
  expect(setOptions).not.toHaveBeenCalled();
  await userEvent.click(modelButton());
  await userEvent.click(screen.getByRole("menuitem", { name: /Effort/ }));
  expect(screen.getByRole("slider")).toHaveAttribute("aria-valuetext", "Standard");
});

test("team chat shows ultracode when auto on", async () => {
  useApp.setState({ teams: { p1: [team(true)] } });
  expect(await slider("t1")).toHaveAttribute("aria-valuetext", "Ultracode");
});

test("leaving ultracode turns auto off", async () => {
  useApp.setState({ teams: { p1: [team(true)] } });
  const s = await slider("t1");
  s.focus();
  fireEvent.keyDown(s, { key: "ArrowLeft" });
  await waitFor(() => expect(api.teamSetAuto).toHaveBeenCalledWith("team1", false));
  expect(setOptions).toHaveBeenCalledWith("t1", { effort: "max" });
});

test("ultracode in a team chat turns auto on", async () => {
  useApp.setState({ teams: { p1: [team(false)] } });
  toUltracode(await slider("t1"));
  await waitFor(() => expect(api.teamSetAuto).toHaveBeenCalledWith("team1", true));
  expect(screen.queryByText(en.teams.new.fromChat)).toBeNull();
});

test("not a git repo disables start", async () => {
  useApp.setState({ git: { "p:p1": null } });
  toUltracode(await slider("s1"));
  await userEvent.type(await screen.findByLabelText(en.teams.new.task), "Voice");
  expect(screen.getByText(en.teams.new.needsGit)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: en.teams.new.start })).toBeDisabled();
});
