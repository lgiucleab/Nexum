/** Tests for the git refresh hook: timer, focus and visibility. */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState } = await import("../../stores/app");
const { useGitRefresh } = await import("./useGitRefresh");

let counts = 0;
let statuses: unknown[] = [];
let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  vi.useFakeTimers();
  counts = 0;
  statuses = [];
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  useApp.setState({
    ...initialState,
    activeProject: "p1",
    rightPanel: true,
    refreshCounts: async () => {
      counts++;
    },
    refreshGit: async (t) => {
      statuses.push(t);
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("refreshes every 10 s while visible and on focus, not while hidden", () => {
  const { unmount } = renderHook(() => useGitRefresh());
  expect(counts).toBe(1); // on mount
  expect(statuses).toEqual([{ projectId: "p1" }]);
  vi.advanceTimersByTime(10_000);
  expect(counts).toBe(2);
  visibility = "hidden";
  vi.advanceTimersByTime(30_000);
  expect(counts).toBe(2);
  visibility = "visible";
  window.dispatchEvent(new Event("focus"));
  expect(counts).toBe(3);
  useApp.setState({ rightPanel: false });
  vi.advanceTimersByTime(10_000);
  expect(counts).toBe(4);
  expect(statuses).toHaveLength(3); // the closed panel is not refreshed
  unmount();
  vi.advanceTimersByTime(10_000);
  expect(counts).toBe(4);
});
