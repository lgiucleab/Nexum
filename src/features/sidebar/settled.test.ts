/** Tests for the card state slot and the Settled rule. */
import { expect, test } from "vitest";
import type { Session } from "../../lib/api";
import { cardState, formatAge, isSettled } from "./settled";

const H = 3_600_000;
const now = 1_000 * H;
const base: Session = {
  id: "s",
  projectId: "p",
  accountId: "a",
  client: "claude",
  title: "t",
  model: null,
  mode: "chat",
  worktreePath: null,
  branch: null,
  cliSessionId: null,
  status: "idle",
  createdAt: 1,
  effort: null,
  permissionMode: null,
  originDevice: null,
  handedTo: null,
  lastActivityAt: null,
};
const needs = { kind: "needs", tool: "Edit" } as const;

test("approval wins over running", () => {
  expect(cardState({ ...base, status: "running" }, needs, null, now)).toEqual({
    kind: "approval",
  });
  expect(cardState({ ...base, status: "running" }, null, null, now)).toEqual({ kind: "running" });
});

test("done within 24h", () => {
  expect(cardState(base, null, now - H, now)).toEqual({ kind: "done" });
});

test("age after 24h", () => {
  const s = { ...base, lastActivityAt: now - 25 * H };
  expect(cardState(s, null, now - 25 * H, now)).toEqual({ kind: "age", ms: 25 * H });
});

test("stopped and error count as idle", () => {
  for (const status of ["stopped", "error"] as const)
    expect(cardState({ ...base, status }, null, now - H, now)).toEqual({ kind: "done" });
});

test("isSettled", () => {
  const at = (h: number) => ({ ...base, lastActivityAt: now - h * H });
  expect(isSettled(at(25), false, now)).toBe(true);
  expect(isSettled(at(23), false, now)).toBe(false);
  expect(isSettled({ ...at(25), status: "running" }, false, now)).toBe(false);
  expect(isSettled(at(25), true, now)).toBe(false);
  // No messages: falls back to createdAt.
  expect(isSettled({ ...base, createdAt: now - 30 * H }, false, now)).toBe(true);
});

test("formatAge", () => {
  expect([0, 5 * 60_000, 3 * H, 50 * H].map(formatAge)).toEqual([
    { unit: "now", n: 0 },
    { unit: "m", n: 5 },
    { unit: "h", n: 3 },
    { unit: "d", n: 2 },
  ]);
});
