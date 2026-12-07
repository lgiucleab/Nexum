/** Tests for the root component: switching between the work grid and the plugins screen. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "./i18n";

// The work grid, sidebar and git panel talk to the backend; stand-ins keep this test on the switch.
vi.mock("./features/panes/PaneGrid", () => ({ PaneGrid: () => <div data-testid="grid-stub" /> }));
vi.mock("./features/sidebar/Sidebar", () => ({ Sidebar: () => null }));
vi.mock("./features/changes/RightPanel", () => ({ RightPanel: () => null }));
vi.mock("./features/changes/useGitRefresh", () => ({ useGitRefresh: () => {} }));
// No Tauri runtime in jsdom: the sync store subscribes to backend events on mount.
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const { useApp, initialState } = await import("./stores/app");
const { useMarket, initialMarket } = await import("./stores/market");
const { default: App } = await import("./App");

beforeEach(() => {
  useApp.setState({ ...initialState, ready: "ok", load: async () => {} });
  useMarket.setState({ ...initialMarket, load: async () => {}, loadMarketplaces: async () => {} });
});

test("rail button opens the plugins screen and back", () => {
  render(<App />);
  const button = screen.getByRole("button", { name: "Plugins" });
  expect(button).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(button);
  expect(useApp.getState().screen).toBe("plugins");
  expect(button).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(button);
  expect(useApp.getState().screen).toBe("work");
});

test("the pane grid stays mounted while the plugins screen shows", () => {
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Plugins" }));
  expect(screen.getByTestId("pane-grid")).toHaveClass("hidden");
  expect(screen.getByTestId("grid-stub")).toBeInTheDocument();
});
