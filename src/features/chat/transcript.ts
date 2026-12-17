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

/** One file a turn changed, for the changed-files card. */
export type ChangedFile = {
  path: string;
  name: string;
  added: number;
  removed: number;
  /** The turn created it (its first diff starts from an empty file). */
  created: boolean;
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
  /** All tool uses of one turn, in one fold; placed where the first one was. */
  | {
      kind: "worked";
      key: string;
      /** The turn's length; null when neither the CLI nor the timestamps tell. */
      durationMs: number | null;
      /** The turn has not ended yet. */
      running: boolean;
      tools: ToolEntry[];
      /** The files the turn's tools changed, one diff per edit, after the tool rows. */
      diffs: { key: string; path: string; unified: string }[];
    }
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
      /** The turn has a "Worked for" fold, which already says how long it took. */
      folded: boolean;
    }
  /** The files a turn changed, summed from its diffs; right after its answer. */
  | {
      kind: "changes";
      key: string;
      files: number;
      added: number;
      removed: number;
      /** Each changed file once, in first-change order. */
      list: ChangedFile[];
      /** Every diff of the turn, in order: what Undo reverses. */
      diffs: { path: string; unified: string }[];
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

/** Added and removed lines of a unified diff; `+++`/`---` file headers are not counted. */
export function diffCounts(unified: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  // Headers only come before the first hunk; after it, "---" is a removed "--" line.
  let inHunk = false;
  for (const line of unified.split("\n")) {
    if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk && (line.startsWith("+++") || line.startsWith("---"))) continue;
    else if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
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

  // The turn being built: where its items start, its fold, its diffs and its event times.
  let turnStart = 0;
  let worked: Extract<Item, { kind: "worked" }> | null = null;
  // Sent messages the CLI has not ended a turn for yet: a send during a turn queues.
  let openTurns = 0;
  let firstAt: number | null = null;
  let lastAt: number | null = null;
  // A tool call since the last text: the next text starts a new paragraph item.
  let afterTool = false;

  /** Ends the current turn: settles its fold and adds its changed-files card. Says if it had a fold. */
  const endTurn = (durationMs: number | null): boolean => {
    const folded = worked !== null;
    if (worked) {
      worked.running = false;
      worked.durationMs =
        durationMs ??
        (firstAt !== null && lastAt !== null && lastAt > firstAt ? lastAt - firstAt : null);
    }
    addChanges();
    turnStart = items.length;
    worked = null;
    firstAt = lastAt = null;
    return folded;
  };

  /** The current turn's fold, made where the turn's first tool use or diff shows up. */
  const fold = (key: string) => {
    if (!worked) {
      worked = { kind: "worked", key, durationMs: null, running: true, tools: [], diffs: [] };
      items.push(worked);
    }
    return worked;
  };

  /** Puts the turn's changed-files card right after its last text (or at its end). */
  const addChanges = () => {
    const diffs = worked?.diffs ?? [];
    if (!diffs.length) return;
    let at = items.length;
    for (let i = items.length - 1; i >= turnStart; i--) {
      if (items[i].kind === "text") {
        at = i + 1;
        break;
      }
    }
    const byPath = new Map<string, ChangedFile>();
    for (const d of diffs) {
      const c = diffCounts(d.unified);
      const f = byPath.get(d.path);
      if (f) {
        f.added += c.added;
        f.removed += c.removed;
      } else
        byPath.set(d.path, {
          path: d.path,
          name: fileName(d.path),
          ...c,
          created: d.unified.startsWith("@@ -0,0 "),
        });
    }
    const list = [...byPath.values()];
    items.splice(at, 0, {
      kind: "changes",
      key: `${diffs[0].key}-changes`,
      files: list.length,
      added: list.reduce((n, f) => n + f.added, 0),
      removed: list.reduce((n, f) => n + f.removed, 0),
      list,
      diffs: diffs.map(({ path, unified }) => ({ path, unified })),
    });
  };

  events.forEach(({ event: e, at }, index) => {
    const key = String(index);
    // A send closes the previous turn only when the CLI owes no turn end
    // (events before any send, or old history without turn ends).
    if (e.type === "user_message" && openTurns++ === 0) endTurn(null);
    firstAt ??= at;
    lastAt = at;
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
        if (prev?.kind === "text" && !afterTool) prev.text += e.text;
        else items.push({ kind: "text", key, text: e.text });
        afterTool = false;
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
        afterTool = true;
        fold(key).tools.push(entry);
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
        afterTool = true;
        fold(key).diffs.push({ key, path: e.path, unified: e.unified });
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
      case "turn_end": {
        openTurns = Math.max(0, openTurns - 1);
        const folded = endTurn(e.duration_ms ?? null);
        items.push({
          kind: "turn",
          key,
          costUsd: e.cost_usd,
          durationMs: e.duration_ms ?? null,
          fiveHourPct,
          isError: e.is_error,
          folded,
        });
        break;
      }
      case "error":
        items.push({ kind: "notice", key, text: e.message });
        break;
      case "exited":
        // The CLI is gone: nobody can answer what it asked anymore.
        for (const p of permissions.values()) if (p.state === "open") p.state = "expired";
        endTurn(null);
        openTurns = 0;
        exited = true;
        break;
      case "cli_view":
        // The conversation goes on in the CLI; its turns are not redrawn here.
        for (const p of permissions.values()) if (p.state === "open") p.state = "expired";
        endTurn(null);
        openTurns = 0;
        // Opening the CLI again with nothing said since adds no second divider.
        if (items[items.length - 1]?.kind !== "cliView") items.push({ kind: "cliView", key });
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
  // A turn still running: its card shows what it changed so far.
  addChanges();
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
