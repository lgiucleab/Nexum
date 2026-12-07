/** Tests for chats from another device: read-only, and "Continue here". */
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { ChatView } = await import("./ChatView");
const { account, project, session } = await import("../panes/testing");

const render = (ui: React.ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);
const remote = session("s1", { originDevice: "d-other" });
const view = <ChatView content={{ kind: "session", id: "s1", view: "chat" }} compact={false} />;
const continueHere = vi.fn(async () => {});

beforeEach(() => {
  continueHere.mockClear();
  useApp.setState({
    ...initialState,
    activeProject: "p1",
    projects: [project],
    accounts: [account],
    status: { a1: { signedIn: true, method: null } },
    sessions: { p1: [remote] },
    events: { s1: [] },
    continueHere,
  });
});

test("remote_session_is_read_only", () => {
  render(view);
  expect(screen.getByText("Read only")).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /Send/ })).toBeNull();
});

test("continue_here_says_it_uses_usage", () => {
  render(view);
  expect(screen.getByText(/uses that account's usage/)).toHaveTextContent("Claude on Work");
  fireEvent.click(screen.getByRole("button", { name: "Continue here" }));
  expect(continueHere).toHaveBeenCalledWith("s1", "a1");
});

test("continue here asks for a folder first when the project has none here", () => {
  useApp.setState({ projects: [{ ...project, path: null }] });
  render(view);
  expect(screen.queryByRole("button", { name: "Continue here" })).toBeNull();
  expect(screen.getByRole("button", { name: "Choose folder first" })).toBeInTheDocument();
});
