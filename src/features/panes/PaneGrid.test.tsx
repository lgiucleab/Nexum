/** Tests for the split grid: layouts, focus, and dropping content on panes. */
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, attach() {}, detach() {}, isRunning: () => false },
}));

const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
/** Renders inside the tooltip provider, as the app does. */
const render = (ui: React.ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);
const { PaneGrid } = await import("./PaneGrid");
const { PANE_MIME } = await import("./drag");
const { WindowButtons } = await import("../shell/WindowButtons");
const { account, project, session } = await import("./testing");

/** Calls to the stubbed store actions. */
let placed: unknown[][] = [];

beforeEach(() => {
  placed = [];
  useApp.setState({
    ...initialState,
    ready: "ok",
    accounts: [account],
    projects: [project],
    sessions: { p1: [session("s1"), session("s2")] },
    events: { s1: [], s2: [] },
    activeProject: "p1",
    dropInPane: (i, c) => void placed.push([i, c]),
    focusPane: () => {},
  });
});

test("grid layout renders four panes and marks the focused one", () => {
  useApp.setState({ layouts: { p1: { kind: "grid", panes: [null, null, null, null], focus: 2 } } });
  render(<PaneGrid />);
  const panes = screen.getAllByTestId("pane");
  expect(panes).toHaveLength(4);
  expect(panes[2]).toHaveClass("ring-primary");
  expect(panes[0]).not.toHaveClass("ring-primary");
});

test("dropping a session on a pane places it", () => {
  useApp.setState({ layouts: { p1: { kind: "two", panes: [null, null], focus: 0 } } });
  render(<PaneGrid />);
  const content = { kind: "session", id: "s2", view: "chat" };
  const dataTransfer = { types: [PANE_MIME], getData: () => JSON.stringify(content) };
  fireEvent.drop(screen.getAllByTestId("pane")[1], { dataTransfer });
  expect(placed).toEqual([[1, content]]);
});

test("single layout shows the full chat header and no pane header; Chat / CLI sits in the chat header", () => {
  useApp.setState({
    layouts: {
      p1: { kind: "single", panes: [{ kind: "session", id: "s1", view: "chat" }], focus: 0 },
    },
  });
  render(
    <>
      <WindowButtons work />
      <PaneGrid />
    </>,
  );
  expect(screen.getByText("Title s1")).toBeInTheDocument();
  // Once, in the chat's own header, not in the fixed top bar.
  expect(screen.getAllByRole("group", { name: "Chat or CLI" })).toHaveLength(1);
  expect(screen.getByRole("banner")).toContainElement(
    screen.getByRole("group", { name: "Chat or CLI" }),
  );
  expect(screen.queryByTestId("pane-header")).toBeNull();
  expect(screen.getAllByTestId("pane")[0]).not.toHaveClass("ring-primary");
});

test("the panes hold no sidebar or panel button: those are fixed to the window", () => {
  const chat = (id: string) => ({ kind: "session" as const, id, view: "chat" as const });
  useApp.setState({ layouts: { p1: { kind: "two", panes: [chat("s1"), chat("s2")], focus: 0 } } });
  render(<PaneGrid />);
  expect(screen.queryByRole("button", { name: "Toggle the right panel" })).toBeNull();
  expect(screen.queryByRole("button", { name: /sidebar/i })).toBeNull();
});
