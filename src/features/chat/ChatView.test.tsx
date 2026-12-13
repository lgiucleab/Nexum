/** Tests for the chat's approval shortcuts: ⌘↵ / Ctrl+Enter allows, Esc denies. */
import { act, fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentEvent } from "../../lib/api";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
const { useApp, initialState } = await import("../../stores/app");
const { isMac } = await import("../../lib/platform");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { ChatView } = await import("./ChatView");
const { useSettings } = await import("../../stores/settings");
const { account, project, session } = await import("../panes/testing");
const { setWidth } = await import("../../test/width");
const en = (await import("../../i18n/en.json")).default;

const render = (ui: React.ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);
const view = <ChatView content={{ kind: "session", id: "s1", view: "chat" }} compact={false} />;
const answer = vi.fn(async () => {});
const send = vi.fn(async () => true);
/** A permission request event. */
const request = (id: string): { event: AgentEvent; at: number } => ({
  event: { type: "permission_request", id, tool: "Bash", input: { command: `run ${id}` } },
  at: 1,
});
/** The shortcut modifier for this OS. */
const mod = { metaKey: isMac, ctrlKey: !isMac };

const matchMedia = window.matchMedia;
afterEach(() => void (window.matchMedia = matchMedia));

beforeEach(() => {
  useSettings.setState({ open: false });
  answer.mockClear();
  send.mockClear();
  useApp.setState({
    ...initialState,
    activeProject: "p1",
    projects: [project],
    accounts: [account],
    status: { a1: { signedIn: true, method: null } },
    sessions: { p1: [session("s1")] },
    events: { s1: [request("r1"), request("r2")] },
    answer,
    send,
  });
});

test("Cmd+Enter allows the newest open card", () => {
  render(view);
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter", ...mod });
  expect(answer).toHaveBeenCalledWith("s1", "r2", "allow");
  expect(send).not.toHaveBeenCalled();
});

test("Esc denies the newest open card", () => {
  render(view);
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(answer).toHaveBeenCalledWith("s1", "r2", "deny");
});

test("Esc does nothing while a menu or dialog is open", () => {
  render(view);
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  document.body.append(menu);
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.keyDown(document.body, { key: "Enter", ...mod });
  menu.remove();
  expect(answer).not.toHaveBeenCalled();
});

test("the shortcuts answer nothing while Settings or another screen covers the chat", () => {
  render(view);
  act(() => useSettings.setState({ open: true }));
  fireEvent.keyDown(document.body, { key: "Enter", ...mod });
  fireEvent.keyDown(document.body, { key: "Escape" });
  act(() => {
    useSettings.setState({ open: false });
    useApp.setState({ screen: "limits" });
  });
  fireEvent.keyDown(document.body, { key: "Enter", ...mod });
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(answer).not.toHaveBeenCalled();
});

test("the changed-files card offers Open diff only where the right panel shows", () => {
  useApp.setState({
    events: {
      s1: [
        { event: { type: "diff", path: "a.rs", unified: "@@ -1 +1 @@\n+a\n-b" }, at: 1 },
        { event: { type: "turn_end", cost_usd: null, is_error: false }, at: 2 },
      ],
    },
  });
  setWidth(1400);
  const { unmount } = render(view);
  expect(screen.getByRole("button", { name: en.chat.openDiff })).toBeInTheDocument();
  unmount();
  setWidth(500);
  render(view);
  expect(screen.queryByRole("button", { name: en.chat.openDiff })).toBeNull();
});

test("Cmd+Enter in the composer sends when no card is open", () => {
  useApp.setState({ events: { s1: [] } });
  render(view);
  const box = screen.getByRole("textbox");
  fireEvent.change(box, { target: { value: "hello" } });
  fireEvent.keyDown(box, { key: "Enter", ...mod });
  expect(answer).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalled();
});

test("Esc in the composer leaves an open @ or / menu to the composer", () => {
  render(view);
  const box = screen.getByRole("textbox");
  // The composer marks its textarea this way while its menu is open.
  box.setAttribute("aria-controls", "menu-list");
  fireEvent.keyDown(box, { key: "Escape" });
  expect(answer).not.toHaveBeenCalled();
});

test("a held shortcut (key repeat) answers nothing more", () => {
  render(view);
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.keyDown(document.body, { key: "Escape", repeat: true });
  expect(answer.mock.calls).toEqual([["s1", "r2", "deny"]]);
});

test("a second press does not answer the same card again or the older one", () => {
  render(view);
  fireEvent.keyDown(document.body, { key: "Enter", ...mod });
  // Pressed again before the CLI confirms: the same card stays newest.
  fireEvent.keyDown(document.body, { key: "Enter", ...mod });
  // The answer comes back; r1 is newest now, and an immediate press must not reach it unseen.
  act(() =>
    useApp.setState((s) => ({
      events: {
        s1: [
          ...s.events.s1,
          {
            event: { type: "permission_answered", id: "r2", decision: "allow", automatic: false },
            at: 2,
          },
        ],
      },
    })),
  );
  fireEvent.keyDown(document.body, { key: "Enter", ...mod });
  expect(answer.mock.calls).toEqual([["s1", "r2", "allow"]]);
});

test("after a session switch the shortcuts answer the new chat's card at once", () => {
  // Codex numbers its requests, so two sessions can each have a card "r1".
  useApp.setState((s) => ({
    sessions: { p1: [...s.sessions.p1, session("s2"), session("s3")] },
    events: { s1: [request("r1")], s2: [request("r1")], s3: [request("r7")] },
  }));
  const { rerender } = render(view);
  fireEvent.keyDown(document.body, { key: "Enter", ...mod });
  const shown = (id: string) => (
    <TooltipProvider>
      <ChatView content={{ kind: "session", id, view: "chat" }} compact={false} />
    </TooltipProvider>
  );
  rerender(shown("s2"));
  fireEvent.keyDown(document.body, { key: "Enter", ...mod });
  rerender(shown("s3"));
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(answer.mock.calls).toEqual([
    ["s1", "r1", "allow"],
    ["s2", "r1", "allow"],
    ["s3", "r7", "deny"],
  ]);
});

test("Cmd+Enter in another pane's composer sends there and answers nothing", () => {
  useApp.setState((s) => ({
    sessions: { p1: [...s.sessions.p1, session("s2")] },
    events: { ...s.events, s2: [] },
  }));
  render(
    <>
      {view}
      <ChatView content={{ kind: "session", id: "s2", view: "chat" }} compact={false} />
    </>,
  );
  const other = screen.getAllByRole("textbox")[1];
  fireEvent.change(other, { target: { value: "hello" } });
  fireEvent.keyDown(other, { key: "Enter", ...mod });
  expect(answer).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledWith({ sessionId: "s2" }, "hello", expect.anything());
});

test("a chat in a git repository shows no Git card (the right panel's Changes has it)", () => {
  useApp.setState({
    git: {
      "p:p1": {
        branch: "dev",
        upstream: null,
        ahead: 0,
        behind: 0,
        hasCommits: true,
        files: [],
        merging: null,
      },
    },
    counts: { p1: { added: 3, removed: 1, untracked: 0 } },
  });
  render(view);
  expect(screen.queryByText("dev")).toBeNull();
  expect(screen.queryByText("Uncommitted changes")).toBeNull();
  expect(screen.queryByRole("button", { name: "Git actions" })).toBeNull();
});
