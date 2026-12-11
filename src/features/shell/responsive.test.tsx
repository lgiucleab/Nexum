/**
 * Tests for the responsive shell: at phone width the rail is hidden and the
 * sidebar opens as a drawer from a menu button in the title bar.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setWidth } from "../../test/width";

// The sidebar, git panel and backend events are stubbed: these tests only cover the layout.
vi.mock("../sidebar/Sidebar", () => ({ Sidebar: () => <div data-testid="sidebar-stub" /> }));
vi.mock("../changes/RightPanel", () => ({ RightPanel: () => null, PanelToggle: () => null }));
vi.mock("../changes/useGitRefresh", () => ({ useGitRefresh: () => {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const { default: en } = await import("../../i18n/en.json");
const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { Shell } = await import("./Shell");

const original = window.matchMedia;
beforeEach(() => useApp.setState({ ...initialState, ready: "ok" }));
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
  act(() => useApp.setState({ screen: "plugins" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("desktop width keeps the rail and sidebar and has no menu button", () => {
  setWidth(1400);
  shell();
  expect(screen.getByRole("navigation", { name: en.shell.rail })).toBeInTheDocument();
  expect(screen.getByTestId("sidebar-stub")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: en.shell.menu })).toBeNull();
});
