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
    placeInPane: (i, c) => void placed.push([i, c]),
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

test("single layout shows the full chat header and no pane header", () => {
  useApp.setState({
    layouts: {
      p1: { kind: "single", panes: [{ kind: "session", id: "s1", view: "chat" }], focus: 0 },
    },
  });
  render(<PaneGrid />);
  expect(screen.getByText("Title s1")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "Chat or CLI" })).toBeInTheDocument();
  expect(screen.queryByTestId("pane-header")).toBeNull();
  expect(screen.getAllByTestId("pane")[0]).not.toHaveClass("ring-primary");
});

test("the panel toggle sits right after the view switch, once per header line", () => {
  useApp.setState({
    layouts: {
      p1: { kind: "single", panes: [{ kind: "session", id: "s1", view: "chat" }], focus: 0 },
    },
  });
  render(<PaneGrid />);
  const toggles = screen.getAllByRole("button", { name: "Toggle the right panel" });
  expect(toggles).toHaveLength(1);
  expect(screen.getByRole("group", { name: "Chat or CLI" }).nextElementSibling).toBe(toggles[0]);
});

test("in split panes each footer's view switch is followed by the panel toggle", () => {
  useApp.setState({
    layouts: {
      p1: {
        kind: "two",
        panes: [
          { kind: "session", id: "s1", view: "chat" },
          { kind: "session", id: "s2", view: "chat" },
        ],
        focus: 0,
      },
    },
  });
  render(<PaneGrid />);
  const switches = screen.getAllByRole("group", { name: "Chat or CLI" });
  const toggles = screen.getAllByRole("button", { name: "Toggle the right panel" });
  expect(toggles).toHaveLength(2);
  switches.forEach((s, i) => expect(s.nextElementSibling).toBe(toggles[i]));
});

test("with the sidebar hidden, split panes still show the sidebar and panes buttons once", async () => {
  const { useSidebar } = await import("../../stores/sidebar");
  const { default: en } = await import("../../i18n/en.json");
  useSidebar.setState({ collapsed: true });
  try {
    const chat = (id: string) => ({ kind: "session" as const, id, view: "chat" as const });
    useApp.setState({
      layouts: { p1: { kind: "two", panes: [chat("s1"), chat("s2")], focus: 0 } },
    });
    const { unmount } = render(<PaneGrid />);
    expect(screen.getAllByRole("button", { name: en.sidebar.show })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Layout:/ })).toHaveLength(1);
    unmount();
    // One pane with a chat: its header has them, so no second row.
    useApp.setState({ layouts: { p1: { kind: "single", panes: [chat("s1")], focus: 0 } } });
    render(<PaneGrid />);
    expect(screen.getAllByRole("button", { name: en.sidebar.show })).toHaveLength(1);
  } finally {
    useSidebar.setState({ collapsed: false });
  }
});
