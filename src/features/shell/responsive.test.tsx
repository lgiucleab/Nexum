/**
 * Tests for the responsive shell: at phone width the rail is hidden and the
 * sidebar opens as a drawer from a menu button in the title bar.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setWidth } from "../../test/width";

// The sidebar, git panel and backend events are stubbed: these tests only cover the layout.
vi.mock("../sidebar/Sidebar", () => ({ Sidebar: () => <div data-testid="sidebar-stub" /> }));
vi.mock("../changes/RightPanel", () => ({
  RightPanel: () => <div data-testid="right-panel-stub" />,
  PanelToggle: () => null,
}));
vi.mock("../changes/useGitRefresh", () => ({ useGitRefresh: () => {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const { default: en } = await import("../../i18n/en.json");
const { useApp, initialState } = await import("../../stores/app");
const { useSync, initialSync } = await import("../../stores/sync");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { Shell } = await import("./Shell");

const original = window.matchMedia;
beforeEach(() => {
  useApp.setState({ ...initialState, ready: "ok" });
  useSync.setState(initialSync);
});
afterEach(() => {
  window.matchMedia = original;
});

/** Renders the shell around an empty main area. */
const shell = () =>
  render(
    <TooltipProvider>
      <Shell main={null} />
    </TooltipProvider>,
  );

test("phone width hides rail and shows menu button", () => {
  setWidth(375);
  shell();
  expect(screen.queryByRole("navigation", { name: en.shell.rail })).toBeNull();
  expect(screen.queryByTestId("sidebar-stub")).toBeNull();
  expect(screen.getByRole("button", { name: en.shell.menu })).toBeInTheDocument();
});

test("menu button opens sidebar drawer", () => {
  setWidth(375);
  shell();
  fireEvent.click(screen.getByRole("button", { name: en.shell.menu }));
  const drawer = screen.getByRole("dialog");
  expect(drawer).toContainElement(screen.getByTestId("sidebar-stub"));
  // Moving to another screen closes the drawer.
  act(() => useApp.setState({ screen: "review" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("desktop width shows the sidebar, with no rail and no menu button", () => {
  setWidth(1400);
  shell();
  expect(screen.queryByRole("navigation", { name: en.shell.rail })).toBeNull();
  expect(screen.getByTestId("sidebar-stub")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: en.shell.menu })).toBeNull();
});

test("phone width does not put the right panel beside the main area", () => {
  setWidth(375);
  shell();
  expect(screen.queryByTestId("right-panel-stub")).toBeNull();
});

test("desktop width keeps the right panel", () => {
  setWidth(1400);
  shell();
  expect(screen.getByTestId("right-panel-stub")).toBeInTheDocument();
});

test("the drawer does not reopen after the window widened and narrowed again", () => {
  setWidth(375);
  const { rerender } = shell();
  fireEvent.click(screen.getByRole("button", { name: en.shell.menu }));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  // matchMedia is not live in the test helper, so widen and re-render by hand.
  const again = () =>
    rerender(
      <TooltipProvider>
        <Shell main={null} />
      </TooltipProvider>,
    );
  setWidth(1400);
  window.dispatchEvent(new Event("resize"));
  again();
  setWidth(375);
  again();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("phone width with the drawer closed still shows a device approval request", () => {
  setWidth(375);
  shell();
  act(() => useSync.setState({ pending: [{ id: "r1", code: "48102297", tampered: false }] }));
  expect(screen.getByRole("dialog", { name: en.sync.approveTitle })).toBeInTheDocument();
});

test("phone width with the drawer closed still shows the sync dialog (the merge)", () => {
  setWidth(375);
  shell();
  act(() => useSync.setState({ dialogOpen: true }));
  expect(screen.getByRole("dialog", { name: en.sync.title })).toBeInTheDocument();
});

test("desktop width shows an approval request once", () => {
  setWidth(1400);
  shell();
  act(() => useSync.setState({ pending: [{ id: "r1", code: "48102297", tampered: false }] }));
  expect(screen.getAllByRole("dialog", { name: en.sync.approveTitle })).toHaveLength(1);
});

test("an error floats below the header row instead of pushing it out from under the window buttons", () => {
  setWidth(1200);
  useApp.setState({ error: { code: "sync.network", message: "" } });
  shell();
  // In flow, the strip would move every screen's 46px header down while the
  // panel buttons stay pinned to the window's top corners.
  const notices = screen.getByRole("alert").closest("[data-notices]");
  expect(notices).not.toBeNull();
  expect(notices).toHaveClass("absolute");
  expect(notices).toHaveClass("top-[52px]");
});
