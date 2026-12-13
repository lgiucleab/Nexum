/** Tests for the chat's approval shortcuts: ⌘↵ / Ctrl+Enter allows, Esc denies. */
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { AgentEvent } from "../../lib/api";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
const { useApp, initialState } = await import("../../stores/app");
const { isMac } = await import("../../lib/platform");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { ChatView } = await import("./ChatView");
const { account, project, session } = await import("../panes/testing");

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

beforeEach(() => {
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
