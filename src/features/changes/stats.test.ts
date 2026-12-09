/** Tests for the Agent tab's session numbers. */
import { expect, test } from "vitest";
import type { AgentEvent } from "../../lib/api";
import { sessionStats } from "./stats";

const at = (event: AgentEvent) => ({ event, at: 0 });

test("counts turns, cost, edited files and tool uses", () => {
  const s = sessionStats([
    at({ type: "session_started", cli_session_id: "c", model: "claude-opus-4" }),
    at({ type: "tool_call", id: "1", name: "Read", input: {} }),
    at({ type: "tool_call", id: "2", name: "Edit", input: {} }),
    at({ type: "tool_call", id: "3", name: "Read", input: {} }),
    at({ type: "diff", path: "a.ts", unified: "" }),
    at({ type: "diff", path: "a.ts", unified: "" }),
    at({ type: "diff", path: "b.ts", unified: "" }),
    at({ type: "turn_end", cost_usd: 0.5, is_error: false }),
    at({ type: "turn_end", cost_usd: null, is_error: true }),
    at({ type: "turn_end", cost_usd: 0.25, is_error: false }),
  ]);
  expect(s).toEqual({
    model: "claude-opus-4",
    turns: 3,
    costUsd: 0.75,
    files: 2,
    tools: [
      ["Read", 2],
      ["Edit", 1],
    ],
  });
});

test("an empty session has no cost and no model", () => {
  expect(sessionStats([])).toEqual({ model: null, turns: 0, costUsd: null, files: 0, tools: [] });
});
