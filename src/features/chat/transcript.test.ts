/** Tests for the transcript reducer shared by live events and stored history. */
import { expect, test } from "vitest";
import type { AgentEvent, StoredMessage } from "../../lib/api";
import {
  buildTranscript,
  contextUse,
  diffCounts,
  fromStored,
  sessionLine,
  type Item,
  type TimedEvent,
} from "./transcript";

/** Wraps events with increasing times. */
const timed = (...events: AgentEvent[]): TimedEvent[] =>
  events.map((event, i) => ({ event, at: 1000 + i }));
const user = (text: string): AgentEvent => ({ type: "user_message", text });
const delta = (text: string): AgentEvent => ({ type: "text_delta", text });
const call = (id: string, name: string, input: unknown): AgentEvent => ({
  type: "tool_call",
  id,
  name,
  input,
});
const result = (id: string, output: string, is_error = false): AgentEvent => ({
  type: "tool_result",
  id,
  output,
  is_error,
});
const request = (id: string, tool: string, input: unknown = {}): AgentEvent => ({
  type: "permission_request",
  id,
  tool,
  input,
});
const turnEnd = (extra: Partial<Extract<AgentEvent, { type: "turn_end" }>> = {}): AgentEvent => ({
  type: "turn_end",
  cost_usd: null,
  is_error: false,
  ...extra,
});
const usage = (pct: number | null): AgentEvent => ({
  type: "usage",
  five_hour_pct: pct,
  five_hour_resets_at: null,
  seven_day_pct: null,
  seven_day_resets_at: null,
});
/** Drops keys so two transcripts can be compared by content. */
const noKeys = (items: Item[]) => items.map((i) => ({ ...i, key: "" }));

test("text deltas merge into one text item", () => {
  const items = buildTranscript(timed(user("hi"), delta("Hel"), delta("lo"), turnEnd()));
  expect(items.map((i) => i.kind)).toEqual(["user", "text", "turn"]);
  expect(items[1]).toMatchObject({ kind: "text", text: "Hello" });
});

test("a turn's tool calls share one fold, results fill their call", () => {
  const items = buildTranscript(
    timed(
      call("t1", "Read", { file_path: "/p/src/a.rs" }),
      call("t2", "Read", { file_path: "C:\\p\\b.rs" }),
      result("t1", "fn a()"),
      result("t2", "nope", true),
      delta("Done"),
      call("t3", "Bash", { command: "cargo test" }),
    ),
  );
  expect(items.map((i) => i.kind)).toEqual(["worked", "text"]);
  const first = items[0] as Extract<Item, { kind: "worked" }>;
  expect(first.tools.map((t) => [t.summary, t.output, t.isError])).toEqual([
    ["a.rs", "fn a()", false],
    ["b.rs", "nope", true],
    ["cargo test", null, false],
  ]);
});

test("a diff goes into the turn's fold and ends the current text", () => {
  const items = buildTranscript(
    timed(delta("a"), { type: "diff", path: "x.rs", unified: "+1" }, delta("b")),
  );
  expect(items.map((i) => i.kind)).toEqual(["text", "worked", "text", "changes"]);
  expect(workedOf(items).diffs.map((d) => d.path)).toEqual(["x.rs"]);
});

test("permission states follow answers", () => {
  const items = buildTranscript(
    timed(
      request("p1", "Bash"),
      request("p2", "Edit"),
      request("p3", "Write"),
      request("p4", "Read"),
      { type: "permission_answered", id: "p1", decision: "allow", automatic: false },
      { type: "permission_answered", id: "p2", decision: "always_allow", automatic: false },
      { type: "permission_answered", id: "p3", decision: "deny", automatic: false },
      { type: "permission_answered", id: "p4", decision: "allow", automatic: true },
    ),
  );
  expect(items.map((i) => i.kind === "permission" && [i.state, i.automatic])).toEqual([
    ["allowed", false],
    ["always", false],
    ["denied", false],
    ["allowed", true],
  ]);
});

test("unanswered_permission_expires_after_exit", () => {
  const items = buildTranscript(timed(request("p1", "Bash"), { type: "exited", code: 0 }));
  expect(items[0]).toMatchObject({ kind: "permission", state: "expired" });
  const open = buildTranscript(timed(request("p1", "Bash")));
  expect(open[0]).toMatchObject({ kind: "permission", state: "open" });
});

test("history_matches_live_stream", () => {
  const live = timed(user("hi"), delta("Hel"), delta("lo"), usage(31), turnEnd({ cost_usd: 0.04 }));
  const stored: StoredMessage[] = [
    { seq: 1, role: "user", event: user("hi"), createdAt: 1 },
    { seq: 2, role: "assistant", event: delta("Hello"), createdAt: 2 },
    { seq: 3, role: "assistant", event: usage(31), createdAt: 3 },
    { seq: 4, role: "assistant", event: turnEnd({ cost_usd: 0.04 }), createdAt: 4 },
  ];
  expect(noKeys(buildTranscript(fromStored(stored)))).toEqual(noKeys(buildTranscript(live)));
});

test("turn item carries cost, duration and last five-hour pct", () => {
  const items = buildTranscript(
    timed(usage(20), usage(31), turnEnd({ cost_usd: 0.04, duration_ms: 18000 })),
  );
  expect(items).toEqual([
    {
      kind: "turn",
      key: "2",
      costUsd: 0.04,
      durationMs: 18000,
      fiveHourPct: 31,
      isError: false,
      folded: false,
    },
  ]);
  const withTools = buildTranscript(timed(call("t1", "Read", {}), turnEnd()));
  expect(withTools[1]).toMatchObject({ kind: "turn", folded: true });
});

test("resumed divider appears only after an exit", () => {
  const started = (model: string): AgentEvent => ({
    type: "session_started",
    cli_session_id: "c",
    model,
  });
  const items = buildTranscript(
    timed(started("opus"), delta("a"), { type: "exited", code: 0 }, started("sonnet")),
  );
  expect(items.map((i) => i.kind)).toEqual(["text", "resumed"]);
  expect(items[1]).toMatchObject({ model: "sonnet" });
});

test("error events become notices with the CLI's text", () => {
  const items = buildTranscript(timed({ type: "error", message: "No conversation found" }));
  expect(items).toEqual([{ kind: "notice", key: "0", text: "No conversation found" }]);
});

test("odd_events_do_not_break_transcript", () => {
  const items = buildTranscript(
    timed(
      call("t1", "Read", "not an object"),
      call("t2", "Mystery", null),
      delta(""),
      { type: "unknown", raw: "{}" },
      result("nobody", "orphan"),
      turnEnd({ duration_ms: null, context_tokens: null, context_window: null }),
    ),
  );
  expect(items.map((i) => i.kind)).toEqual(["worked", "turn"]);
  const tools = (items[0] as Extract<Item, { kind: "worked" }>).tools;
  expect(tools.map((t) => t.summary)).toEqual(["", ""]);
  expect(JSON.stringify(items)).not.toContain("undefined");
  expect(items[1]).toMatchObject({ costUsd: null, durationMs: null, fiveHourPct: null });
});

test("sessionLine prefers a pending permission", () => {
  expect(
    sessionLine(buildTranscript(timed(delta("Tests green.\nMore"), request("p", "Edit")))),
  ).toEqual({
    kind: "needs",
    tool: "Edit",
  });
  expect(sessionLine(buildTranscript(timed(delta("\n  Tests green.  \nMore"))))).toEqual({
    kind: "text",
    text: "Tests green.",
  });
  expect(sessionLine(buildTranscript(timed(delta("x".repeat(100)))))).toEqual({
    kind: "text",
    text: "x".repeat(80),
  });
  expect(sessionLine([])).toBeNull();
});

test("contextUse reads the last turn_end", () => {
  expect(contextUse(timed(turnEnd({ context_tokens: 220000, context_window: 1000000 })))).toBe(
    0.22,
  );
  expect(
    contextUse(
      timed(turnEnd({ context_tokens: 1, context_window: 10 }), turnEnd({ context_tokens: 5 })),
    ),
  ).toBeNull();
  expect(contextUse(timed(user("hi")))).toBeNull();
});

test("cli_view events become a divider", () => {
  const started: AgentEvent = { type: "session_started", cli_session_id: "c", model: "opus" };
  const items = buildTranscript(
    timed(
      started,
      request("p1", "Bash"),
      { type: "exited", code: null },
      { type: "cli_view" },
      user("back"),
      started,
    ),
  );
  // One divider for the switch; resuming after it is not a second "resumed" one.
  expect(items.map((i) => i.kind)).toEqual(["permission", "cliView", "user"]);
  expect(items[0]).toMatchObject({ state: "expired" });
});

const diff = (path: string, unified: string): AgentEvent => ({ type: "diff", path, unified });
/** The one `worked` item in `items`. */
const workedOf = (items: Item[]) =>
  items.find((i) => i.kind === "worked") as Extract<Item, { kind: "worked" }>;

test("tools of one turn fold into one worked item", () => {
  const items = buildTranscript(
    timed(
      user("go"),
      call("t1", "Read", { file_path: "/p/a.rs" }),
      delta("Checking."),
      call("t2", "Bash", { command: "cargo test" }),
      result("t2", "ok"),
      delta("All green."),
      turnEnd(),
    ),
  );
  expect(items.map((i) => i.kind)).toEqual(["user", "worked", "text", "text", "turn"]);
  expect(workedOf(items).tools.map((t) => [t.summary, t.output])).toEqual([
    ["a.rs", null],
    ["cargo test", "ok"],
  ]);
  expect(workedOf(items).key).toBe("1");
});

test("worked duration comes from turn end, else timestamps, else null", () => {
  const fromEnd = buildTranscript(
    timed(user("go"), call("t1", "Read", {}), turnEnd({ duration_ms: 134000 })),
  );
  expect(workedOf(fromEnd).durationMs).toBe(134000);
  const fromTimes = buildTranscript([
    { event: user("go"), at: 1000 },
    { event: call("t1", "Read", {}), at: 2000 },
    { event: turnEnd(), at: 6000 },
  ]);
  expect(workedOf(fromTimes).durationMs).toBe(5000);
  const unknown = buildTranscript([
    { event: call("t1", "Read", {}), at: 7 },
    { event: turnEnd(), at: 7 },
  ]);
  expect(workedOf(unknown).durationMs).toBeNull();
});

test("running turn's fold is marked running", () => {
  const running = buildTranscript(timed(user("go"), call("t1", "Read", {})));
  expect(workedOf(running).running).toBe(true);
  const ended = buildTranscript(timed(user("go"), call("t1", "Read", {}), turnEnd()));
  expect(workedOf(ended).running).toBe(false);
  const exited = buildTranscript(
    timed(user("go"), call("t1", "Read", {}), { type: "exited", code: 0 }),
  );
  expect(workedOf(exited).running).toBe(false);
});

test("changes sums the turn's diffs", () => {
  const items = buildTranscript(
    timed(
      user("go"),
      diff("a.rs", "@@ -1,1 +1,3 @@\n+a\n+b\n+c\n-d"),
      diff("b.rs", "@@ -0,0 +1,2 @@\n+x\n+y"),
      delta("Done."),
      turnEnd(),
    ),
  );
  expect(items.map((i) => i.kind)).toEqual(["user", "worked", "text", "changes", "turn"]);
  expect(workedOf(items).diffs.map((d) => d.path)).toEqual(["a.rs", "b.rs"]);
  expect(items[3]).toMatchObject({ kind: "changes", files: 2, added: 5, removed: 1 });
  // A turn without diffs gets no card.
  const plain = buildTranscript(timed(user("go"), delta("Hi."), turnEnd()));
  expect(plain.some((i) => i.kind === "changes")).toBe(false);
});

test("changes lists each file once, newest name, with its counts and whether it is new", () => {
  const items = buildTranscript(
    timed(
      user("go"),
      diff("/p/src/a.rs", "@@ -1,1 +1,2 @@\n+a\n+b\n-d"),
      diff("/p/b.rs", "@@ -0,0 +1,2 @@\n+x\n+y"),
      diff("/p/src/a.rs", "@@ -4,1 +4,1 @@\n+e\n-f"),
      turnEnd(),
    ),
  );
  const card = items.find((i) => i.kind === "changes");
  expect(card).toMatchObject({
    list: [
      { path: "/p/src/a.rs", name: "a.rs", added: 3, removed: 2, created: false },
      { path: "/p/b.rs", name: "b.rs", added: 2, removed: 0, created: true },
    ],
  });
  // Every diff, in order, for Undo.
  expect(card?.kind === "changes" && card.diffs.map((d) => d.path)).toEqual([
    "/p/src/a.rs",
    "/p/b.rs",
    "/p/src/a.rs",
  ]);
});

test("diffCounts ignores headers", () => {
  const unified = "--- a/x.rs\n+++ b/x.rs\n@@ -1,3 +1,2 @@\n-old\n+new\n--- dashes\n same";
  // "--- dashes" after the hunk header is a removed line "-- dashes", not a header.
  expect(diffCounts(unified)).toEqual({ added: 1, removed: 2 });
  expect(diffCounts("+1")).toEqual({ added: 1, removed: 0 });
});

test("turns survive a send while one is running", () => {
  const items = buildTranscript(
    timed(
      user("first"),
      call("a", "Edit", { file_path: "/p/a.rs" }),
      diff("a.rs", "+1"),
      user("second"),
      call("b", "Read", { file_path: "/p/b.rs" }),
      turnEnd({ duration_ms: 1000 }),
      call("c", "Edit", { file_path: "/p/c.rs" }),
      diff("c.rs", "+1\n+2"),
      turnEnd({ duration_ms: 2000 }),
    ),
  );
  expect(items.map((i) => i.kind)).toEqual([
    "user",
    "worked",
    "user",
    "changes",
    "turn",
    "worked",
    "changes",
    "turn",
  ]);
  const [one, two] = items.filter((i) => i.kind === "worked");
  expect(one).toMatchObject({ running: false, durationMs: 1000 });
  expect(one.tools.map((t) => t.id)).toEqual(["a", "b"]);
  expect(two).toMatchObject({ running: false, durationMs: 2000 });
  expect(two.tools.map((t) => t.id)).toEqual(["c"]);
  const [c1, c2] = items.filter((i) => i.kind === "changes");
  expect(c1).toMatchObject({ files: 1, added: 1 });
  expect(c2).toMatchObject({ files: 1, added: 2 });
});

test("a send ends a turn that never got its end when no turn is open", () => {
  // Events before any user message (old history): the next send closes them.
  const items = buildTranscript(timed(call("a", "Read", {}), user("next"), call("b", "Read", {})));
  const [one, two] = items.filter((i) => i.kind === "worked");
  expect(one).toMatchObject({ running: false });
  expect(two).toMatchObject({ running: true });
});

test("back-to-back cli_view events with no message between them show one divider", () => {
  const started: AgentEvent = { type: "session_started", cli_session_id: "c", model: "opus" };
  const items = buildTranscript(
    timed(user("hi"), { type: "cli_view" }, started, { type: "cli_view" }, { type: "cli_view" }),
  );
  expect(items.map((i) => i.kind)).toEqual(["user", "cliView"]);
});
