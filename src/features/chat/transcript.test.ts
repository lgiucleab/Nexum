/** Tests for the transcript reducer shared by live events and stored history. */
import { expect, test } from "vitest";
import type { AgentEvent, StoredMessage } from "../../lib/api";
import {
  buildTranscript,
  contextUse,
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

test("tool calls group until text arrives, results fill their call", () => {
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
  expect(items.map((i) => i.kind)).toEqual(["tools", "text", "tools"]);
  const first = items[0] as Extract<Item, { kind: "tools" }>;
  expect(first.tools.map((t) => [t.summary, t.output, t.isError])).toEqual([
    ["a.rs", "fn a()", false],
    ["b.rs", "nope", true],
  ]);
  expect(first.at).toBe(1000);
  expect((items[2] as Extract<Item, { kind: "tools" }>).tools[0].summary).toBe("cargo test");
});

test("a diff ends the current text and tool group", () => {
  const items = buildTranscript(
    timed(delta("a"), { type: "diff", path: "x.rs", unified: "+1" }, delta("b")),
  );
  expect(items.map((i) => i.kind)).toEqual(["text", "diff", "text"]);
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
    { kind: "turn", key: "2", costUsd: 0.04, durationMs: 18000, fiveHourPct: 31, isError: false },
  ]);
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
  expect(items.map((i) => i.kind)).toEqual(["tools", "turn"]);
  const tools = (items[0] as Extract<Item, { kind: "tools" }>).tools;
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
