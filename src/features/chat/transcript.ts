/**
 * Turns a session's events into the items the chat shows. Live events and
 * stored history both go through `buildTranscript`, so a reopened chat looks
 * exactly like the live one did.
 */
import type { AgentEvent, AttachmentRef, StoredMessage, TeamRole } from "../../lib/api";

/** An event with the time Nexum got it (stored createdAt, or Date.now() when live). */
export type TimedEvent = { event: AgentEvent; at: number };

/** One tool use inside a group of tool rows. */
export type ToolEntry = {
  id: string;
  name: string;
  /** What the tool worked on: a file name or a command; "" when unknown. */
  summary: string;
  input: unknown;
  output: string | null;
  isError: boolean;
};

/** Where a permission request stands. */
export type PermissionState = "open" | "allowed" | "always" | "denied" | "expired";

/** One entry in the chat. `key` is the index of its first event, stable while streaming. */
export type Item =
  | {
      kind: "user";
      key: string;
      text: string;
      attachments: AttachmentRef[];
      /** The team agent it was handed over from. */
      from?: TeamRole;
    }
  | { kind: "text"; key: string; text: string }
  | { kind: "tools"; key: string; tools: ToolEntry[]; at: number }
  | { kind: "diff"; key: string; path: string; unified: string }
  | {
      kind: "permission";
      key: string;
      id: string;
      tool: string;
      input: unknown;
      state: PermissionState;
      automatic: boolean;
      at: number;
    }
  | {
      kind: "turn";
      key: string;
      costUsd: number | null;
      durationMs: number | null;
      fiveHourPct: number | null;
      isError: boolean;
    }
  | { kind: "notice"; key: string; text: string }
  | { kind: "resumed"; key: string; model: string | null }
  | { kind: "cliView"; key: string };

/** Stored history in the reducer's input shape. */
export function fromStored(messages: StoredMessage[]): TimedEvent[] {
  return messages.map((m) => ({ event: m.event, at: m.createdAt }));
}

/** The last path segment, for `/` and `\` separators alike. */
function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? "";
}

/** What a tool worked on, read from its input when the input says so. */
export function toolSummary(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const i = input as Record<string, unknown>;
  for (const field of ["file_path", "notebook_path", "path"]) {
    if (typeof i[field] === "string") return fileName(i[field]);
  }
  return typeof i.command === "string" ? i.command : "";
}

const DECISION_STATE = { allow: "allowed", always_allow: "always", deny: "denied" } as const;

/** Builds the chat items in one pass over the events. */
export function buildTranscript(events: TimedEvent[]): Item[] {
  const items: Item[] = [];
  const tools = new Map<string, ToolEntry>();
  const permissions = new Map<string, Extract<Item, { kind: "permission" }>>();
  let fiveHourPct: number | null = null;
  let exited = false;
  const last = () => items[items.length - 1];

  events.forEach(({ event: e, at }, index) => {
    const key = String(index);
    switch (e.type) {
      case "user_message":
        items.push({
          kind: "user",
          key,
          text: e.text,
          attachments: e.attachments ?? [],
          ...(e.from ? { from: e.from } : {}),
        });
        break;
      case "text_delta": {
        if (!e.text) break;
        const prev = last();
        if (prev?.kind === "text") prev.text += e.text;
        else items.push({ kind: "text", key, text: e.text });
        break;
      }
      case "tool_call": {
        const entry: ToolEntry = {
          id: e.id,
          name: e.name,
          summary: toolSummary(e.input),
          input: e.input,
          output: null,
          isError: false,
        };
        tools.set(e.id, entry);
        const prev = last();
        if (prev?.kind === "tools") prev.tools.push(entry);
        else items.push({ kind: "tools", key, tools: [entry], at });
        break;
      }
      case "tool_result": {
        const entry = tools.get(e.id);
        if (entry) {
          entry.output = e.output;
          entry.isError = e.is_error;
        }
        break;
      }
      case "diff":
        items.push({ kind: "diff", key, path: e.path, unified: e.unified });
        break;
      case "permission_request": {
        const item = {
          kind: "permission" as const,
          key,
          id: e.id,
          tool: e.tool,
          input: e.input,
          state: "open" as PermissionState,
          automatic: false,
          at,
        };
        permissions.set(e.id, item);
        items.push(item);
        break;
      }
      case "permission_answered": {
        const item = permissions.get(e.id);
        if (item) {
          item.state = DECISION_STATE[e.decision];
          item.automatic = e.automatic;
        }
        break;
      }
      case "usage":
        if (e.five_hour_pct !== null) fiveHourPct = e.five_hour_pct;
        break;
      case "turn_end":
        items.push({
          kind: "turn",
          key,
          costUsd: e.cost_usd,
          durationMs: e.duration_ms ?? null,
          fiveHourPct,
          isError: e.is_error,
        });
        break;
      case "error":
        items.push({ kind: "notice", key, text: e.message });
        break;
      case "exited":
        // The CLI is gone: nobody can answer what it asked anymore.
        for (const p of permissions.values()) if (p.state === "open") p.state = "expired";
        exited = true;
        break;
      case "cli_view":
        // The conversation goes on in the CLI; its turns are not redrawn here.
        for (const p of permissions.values()) if (p.state === "open") p.state = "expired";
        items.push({ kind: "cliView", key });
        exited = false;
        break;
      case "session_started":
        if (exited) items.push({ kind: "resumed", key, model: e.model });
        exited = false;
        break;
      case "unknown":
        break;
    }
  });
  return items;
}

/**
 * The last element matching `test`. Array.findLast would do, but older macOS
 * Safari (before 15.4) lacks it and Tauri's webview there is that Safari.
 */
function lastOf<T>(list: T[], test: (t: T) => boolean): T | undefined {
  for (let i = list.length - 1; i >= 0; i--) if (test(list[i])) return list[i];
}

/** The sidebar's status line: a pending permission first, else the last reply's first line. */
export function sessionLine(
  items: Item[],
): { kind: "needs"; tool: string } | { kind: "text"; text: string } | null {
  const open = items.find((i) => i.kind === "permission" && i.state === "open");
  if (open?.kind === "permission") return { kind: "needs", tool: open.tool };
  const text = lastOf(items, (i) => i.kind === "text");
  if (text?.kind !== "text") return null;
  const line = text.text
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean);
  return line ? { kind: "text", text: line.slice(0, 80) } : null;
}

/** How full the context window is after the last turn, 0..1; null when the CLI did not say. */
export function contextUse(events: TimedEvent[]): number | null {
  const last = lastOf(events, (t) => t.event.type === "turn_end")?.event;
  if (last?.type !== "turn_end" || !last.context_tokens || !last.context_window) return null;
  return last.context_tokens / last.context_window;
}
