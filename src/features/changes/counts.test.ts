/** Tests for the right panel's line counts per target. */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState } = await import("../../stores/app");
const { useTargetCounts } = await import("./counts");
const { session } = await import("../panes/testing");

beforeEach(() => {
  useApp.setState({
    ...initialState,
    sessions: { p1: [session("s1", { worktreePath: "/w/s1", branch: "nexum/x" }), session("s2")] },
    counts: {
      p1: { added: 9, removed: 9, untracked: 9 },
      "s:s1": { added: 3, removed: 1, untracked: 1 },
    },
    // The same lines edited twice: git counts them once, the diff events would twice.
    events: {
      s1: [1, 2].map((at) => ({
        event: { type: "diff" as const, path: "a.ts", unified: "@@ -1 +1 @@\n-a\n+b\n" },
        at,
      })),
    },
  });
});

test("a worktree session shows git's counts for its worktree", () => {
  const { result } = renderHook(() => useTargetCounts({ sessionId: "s1" }));
  expect(result.current).toEqual({ added: 3, removed: 1, untracked: 1 });
});

test("a session in the project folder shows the folder's counts", () => {
  const { result } = renderHook(() => useTargetCounts({ sessionId: "s2" }));
  expect(result.current).toEqual({ added: 9, removed: 9, untracked: 9 });
});
