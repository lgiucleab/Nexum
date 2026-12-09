/** The Agent tab's numbers for one session, from its events. */
import type { TimedEvent } from "../chat/transcript";

/** What the Agent tab shows about a session's work. */
export type Stats = {
  /** Model the CLI last reported; null before its first reply. */
  model: string | null;
  turns: number;
  /** Sum of the turns' API cost equivalent; null when no turn reported one. */
  costUsd: number | null;
  /** Distinct files edited. */
  files: number;
  /** Tool name and uses, most used first. */
  tools: [string, number][];
};

/** Counts a session's turns, cost, edited files and tool uses. */
export function sessionStats(events: TimedEvent[]): Stats {
  let model: string | null = null;
  let turns = 0;
  let costUsd: number | null = null;
  const files = new Set<string>();
  const tools = new Map<string, number>();
  for (const { event: e } of events) {
    if (e.type === "session_started") model = e.model ?? model;
    else if (e.type === "turn_end") {
      turns++;
      if (e.cost_usd != null) costUsd = (costUsd ?? 0) + e.cost_usd;
    } else if (e.type === "diff") files.add(e.path);
    else if (e.type === "tool_call") tools.set(e.name, (tools.get(e.name) ?? 0) + 1);
  }
  return {
    model,
    turns,
    costUsd,
    files: files.size,
    tools: [...tools].sort((a, b) => b[1] - a[1]),
  };
}
