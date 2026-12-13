/**
 * Tests for the root component: the sign-in gate, and switching between the
 * work grid and the plugins screen.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { SyncStatus } from "./lib/api";
import "./i18n";

// The work grid, sidebar and git panel talk to the backend; stand-ins keep this test on the switch.
vi.mock("./features/panes/PaneGrid", () => ({ PaneGrid: () => <div data-testid="grid-stub" /> }));
vi.mock("./features/sidebar/Sidebar", () => ({ Sidebar: () => null }));
vi.mock("./features/changes/RightPanel", () => ({ RightPanel: () => null }));
vi.mock("./features/changes/useGitRefresh", () => ({ useGitRefresh: () => {} }));
// No Tauri runtime in jsdom: the sync store subscribes to backend events on mount.
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
// The sync commands the gate's store calls; the rest of the API stays real.
const api = vi.hoisted(() => ({
  syncStatus: vi.fn(),
  syncSignOut: vi.fn(async () => undefined),
  profileGet: vi.fn(async () => null),
}));
vi.mock("./lib/api", async (real) => ({ ...(await real<object>()), ...api }));

const { useApp, initialState } = await import("./stores/app");
const { useMarket, initialMarket } = await import("./stores/market");
const { useSync, initialSync } = await import("./stores/sync");
const { default: App } = await import("./App");

/** A configured build's status. */
const status = (signedIn: boolean): SyncStatus => ({
  configured: true,
  signedIn,
  email: null,
  enabled: signedIn,
  deviceReady: signedIn,
  accountHasData: null,
  syncUrl: "https://sync.example.dev",
});

beforeEach(() => {
  vi.clearAllMocks();
  useApp.setState({ ...initialState, ready: "ok", load: async () => {} });
  useMarket.setState({ ...initialMarket, load: async () => {}, loadMarketplaces: async () => {} });
  // Signed in by default; the engine events and polling stay off.
  useSync.setState({ ...initialSync, status: status(true), checked: true, init: () => () => {} });
});

test("gate shows the sign-in screen when signed out", () => {
  useSync.setState({ status: status(false) });
  render(<App />);
  expect(screen.getByRole("heading", { level: 1, name: "Every agent, one place" })).toBeVisible();
  expect(screen.queryByTestId("pane-grid")).toBeNull();
});

test("gate shows the app when signed in", () => {
  render(<App />);
  expect(screen.getByTestId("pane-grid")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Continue with GitHub" })).toBeNull();
});

test("gate shows the app when sync isn't configured", () => {
  useSync.setState({ status: { ...status(false), configured: false, syncUrl: null } });
  render(<App />);
  expect(screen.getByTestId("pane-grid")).toBeInTheDocument();
});

test("gate shows nothing until the status is known", () => {
  useSync.setState({ status: null, checked: false });
  const { container } = render(<App />);
  expect(container).toBeEmptyDOMElement();
});

test("gate shows the app when the first status check fails", () => {
  useSync.setState({ status: null, checked: true });
  render(<App />);
  expect(screen.getByTestId("pane-grid")).toBeInTheDocument();
});

test("gate returns after sign-out", async () => {
  render(<App />);
  api.syncStatus.mockResolvedValue(status(false));
  await act(() => useSync.getState().signOut());
  expect(api.syncSignOut).toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Continue with GitHub" })).toBeInTheDocument();
});

test("account deleted elsewhere returns to the sign-in screen", async () => {
  render(<App />);
  // The engine reports the deletion; the backend has already forgotten the account.
  api.syncStatus
    .mockRejectedValueOnce({ code: "sync.account_deleted", message: "" })
    .mockResolvedValue(status(false));
  await act(() => useSync.getState().refresh());
  expect(screen.getByRole("button", { name: "Continue with GitHub" })).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("Your Nexum account was deleted.");
  expect(api.syncSignOut).not.toHaveBeenCalled();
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
