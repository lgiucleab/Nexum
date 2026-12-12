/** Tests for `dueItems`: which queued prompts this device should send now. */
import { describe, expect, it } from "vitest";
import type { Project, QueueItem, Session } from "../../lib/api";
import { GRACE_MS, dueItems } from "./due";

const session = (over: Partial<Session> = {}) =>
  ({
    id: "s",
    projectId: "p",
    accountId: "a",
    status: "idle",
    originDevice: null,
    handedTo: null,
    lastActivityAt: null,
    ...over,
  }) as Session;
const item = (over: Partial<QueueItem> = {}): QueueItem => ({
  id: "q",
  sessionId: "s",
  prompt: "go",
  runAfter: 1000,
  window: "five_hour",
  originDevice: null,
  createdAt: 0,
  ...over,
});
const project: Project = { id: "p", name: "p", path: "/x", createdAt: 0 };
const ctx = (s: Session, p: Project = project, signedIn = true) => ({
  sessions: [s],
  projects: [p],
  status: { a: { signedIn, method: null } },
  running: {} as Record<string, boolean>,
});

describe("dueItems", () => {
  it("sends this device's item at run_after", () => {
    expect(dueItems([item()], ctx(session()), 999)).toEqual([]);
    expect(dueItems([item()], ctx(session()), 1000)).toHaveLength(1);
  });

  it("another device's item waits the grace period", () => {
    const other = item({ originDevice: "d2" });
    const remote = session({ originDevice: "d2" });
    expect(dueItems([other], ctx(remote), 1000 + GRACE_MS - 1)).toEqual([]);
    expect(dueItems([other], ctx(remote), 1000 + GRACE_MS)).toHaveLength(1);
  });

  it("waits while the session is running", () => {
    expect(dueItems([item()], ctx(session({ status: "running" })), 5000)).toEqual([]);
  });

  it("a backup device skips items it cannot run", () => {
    const other = item({ originDevice: "d2" });
    const late = 1000 + GRACE_MS;
    const remote = session({ originDevice: "d2" });
    expect(dueItems([other], ctx(remote, { ...project, path: null }), late)).toEqual([]);
    expect(dueItems([other], ctx(remote, project, false), late)).toEqual([]);
  });

  it("skips a chat open in the CLI view", () => {
    const c = { ...ctx(session()), running: { "cli:s": true } };
    expect(dueItems([item()], c, 5000)).toEqual([]);
  });

  it("sends one item per chat at a time, the earliest", () => {
    const first = item({ id: "q1", runAfter: 10 });
    const second = item({ id: "q2", runAfter: 20 });
    expect(dueItems([first, second], ctx(session()), 5000).map((q) => q.id)).toEqual(["q1"]);
  });

  it("skips items whose session isn't here", () => {
    expect(dueItems([item({ sessionId: "gone" })], ctx(session()), 5000)).toEqual([]);
  });
});
