/**
 * The Background tasks selector: every project's work that runs or waits in
 * no visible pane, built from what the store already holds (queue, sessions,
 * layouts, teams, running terminals) plus the backend's one-shot runs and
 * limits readings. Grouped by project, the active one first, the limits rows
 * last in a group of their own. Pure; the tab and the badge render it.
 */
import type { QueueItem, Task, TeamRole } from "../../lib/api";
import {
  activeLayout,
  activeTab,
  findSession,
  panelTarget,
  shownSideChat,
  sideKey,
  targetKey,
  type State,
} from "../../stores/app";
import { buildTranscript, sessionLine, type TimedEvent } from "../chat/transcript";

/** Where a row stands. Only Running and Needs you are clay and count in the badge. */
export type RowState = "queued" | "running" | "needs" | "done" | "failed" | "stopped";

/** What a row's buttons do. */
export type RowAction = "open" | "stop" | "sendNow" | "cancel" | "retry" | "dismiss";

/** What a row is. */
export type RowKind =
  | "queued"
  | "chat"
  | "agent"
  | "handOver"
  | "command"
  | "shell"
  | "cliView"
  | "panelShell"
  | "oneShot"
  | "limits";

/** One listed task and what its actions need. */
export type Row = {
  key: string;
  kind: RowKind;
  state: RowState;
  actions: RowAction[];
  /** The user's own text (a chat's title, a prompt, a command); "" when the tab names it. */
  title: string;
  projectId: string | null;
  sessionId?: string;
  accountId?: string | null;
  /** A queued prompt's send time, a turn's or a task's start, or a task's end (Unix ms). */
  at?: number | null;
  item?: QueueItem;
  task?: Task;
  /** A terminal's registry key. */
  termKey?: string;
  /** A panel shell's tab. */
  tabId?: string;
  team?: string;
  role?: TeamRole;
  /** A hand-over's receiver. */
  to?: TeamRole;
  /** A queued prompt another device queued. */
  fromDevice?: boolean;
};

/** One project's rows; `projectId` null is the Accounts group (the limits rows). */
export type Group = { projectId: string | null; rows: Row[] };

/** Rows in a group: Needs you first, then Running, Queued, Failed, Stopped, Done. */
const RANK: Record<RowState, number> = {
  needs: 0,
  running: 1,
  queued: 2,
  failed: 3,
  stopped: 4,
  done: 5,
};

/** Whether each events array ends with an open permission question; arrays are never changed in place. */
const asked = new WeakMap<TimedEvent[], boolean>();

/** Whether a session waits for a permission answer (as its sidebar card says). */
function needsYou(state: State, sessionId: string): boolean {
  const events = state.events[sessionId];
  if (!events) return false;
  let open = asked.get(events);
  if (open === undefined) {
    open = sessionLine(buildTranscript(events))?.kind === "needs";
    asked.set(events, open);
  }
  return open;
}

/** When a session's current turn started: its last message's time, else its last activity. */
function turnStart(state: State, sessionId: string, fallback: number): number {
  const events = state.events[sessionId] ?? [];
  for (let i = events.length - 1; i >= 0; i--)
    if (events[i].event.type === "user_message") return events[i].at;
  return fallback;
}

/** What is on screen: the active project's panes, the Side chat tab's chat, the Terminal tab's shell. */
function onScreen(state: State) {
  const panes = new Set(
    activeLayout(state).panes.flatMap((p) =>
      p && p.kind !== "draft" ? [`${p.kind}:${p.id}`] : [],
    ),
  );
  let side: string | null = null;
  let shell: string | null = null;
  if (state.rightPanel && state.activeProject) {
    const tab = activeTab(state);
    const key = sideKey(state);
    if (tab.kind === "sidechat" && key) side = shownSideChat(state, key)?.id ?? null;
    const target = panelTarget(state);
    if (tab.kind === "terminal" && target) shell = `panel:${targetKey(target)}:${tab.id}`;
  }
  return { session: (id: string) => panes.has(`session:${id}`) || id === side, panes, shell };
}

/** Rows for the chats and team agents that run or wait off screen. */
function sessionRows(state: State, shown: ReturnType<typeof onScreen>): Row[] {
  const rows: Row[] = [];
  const agents = new Map<string, { team: string; role: TeamRole }>();
  for (const team of Object.values(state.teams).flat()) {
    for (const a of team.agents) agents.set(a.sessionId, { team: team.name, role: a.role });
    // A hand-over waits in its sender's chat.
    for (const h of team.handovers) {
      const from = team.agents.find((a) => a.role === h.from)?.sessionId;
      if (!from || shown.session(from)) continue;
      rows.push({
        key: `handover:${h.id}`,
        kind: "handOver",
        state: "needs",
        actions: ["open"],
        title: "",
        projectId: team.projectId,
        sessionId: from,
        at: h.createdAt,
        team: team.name,
        role: h.from,
        to: h.to,
      });
    }
  }
  for (const s of Object.values(state.sessions).flat()) {
    if (s.status !== "running" || shown.session(s.id)) continue;
    const agent = agents.get(s.id);
    const needs = needsYou(state, s.id);
    rows.push({
      key: `chat:${s.id}`,
      kind: agent ? "agent" : "chat",
      state: needs ? "needs" : "running",
      actions: needs ? ["open"] : ["open", "stop"],
      title: s.title,
      projectId: s.projectId,
      sessionId: s.id,
      accountId: s.accountId,
      at: turnStart(state, s.id, s.lastActivityAt ?? s.createdAt),
      ...agent,
    });
  }
  return rows;
}

/** A running terminal's actions. */
const OPEN_STOP: RowAction[] = ["open", "stop"];

/** Rows for the shells, saved commands, CLI views and panel shells running off screen. */
function terminalRows(state: State, shown: ReturnType<typeof onScreen>): Row[] {
  const rows: Row[] = [];
  for (const [key, on] of Object.entries(state.running)) {
    if (!on || key === shown.shell) continue;
    const [kind, a, b, tabId] = key.split(":");
    const base = { key, termKey: key, state: "running" as const, actions: OPEN_STOP };
    if (kind === "command") {
      const c = Object.values(state.commands)
        .flat()
        .find((x) => x.id === a);
      if (c && !shown.panes.has(key))
        rows.push({ ...base, kind: "command", title: c.command, projectId: c.projectId });
    } else if (kind === "terminal") {
      const p = Object.entries(state.terminalsByProject).find(([, l]) => l.some((t) => t.id === a));
      if (p && !shown.panes.has(key))
        rows.push({ ...base, kind: "shell", title: "", projectId: p[0] });
    } else if (kind === "cli") {
      const s = findSession(state, a);
      if (s && !shown.session(s.id))
        rows.push({
          ...base,
          kind: "cliView",
          title: s.title,
          projectId: s.projectId,
          sessionId: s.id,
        });
    } else if (kind === "panel") {
      // `panel:<s|p>:<id>:<tab>`: a Terminal tab's shell for a chat or a project.
      const s = a === "s" ? findSession(state, b) : undefined;
      const projectId = a === "p" ? b : s?.projectId;
      if (projectId)
        rows.push({ ...base, kind: "panelShell", title: "", projectId, sessionId: s?.id, tabId });
    }
  }
  return rows;
}

/** Rows for the queued prompts: listed until sent or cancelled. */
function queueRows(state: State): Row[] {
  return state.queue.flatMap((item): Row[] => {
    const s = findSession(state, item.sessionId);
    if (!s) return [];
    const retry = state.queueRetry[item.id];
    const failed = !!retry && !retry.lost;
    // Another device's item, or one another device is sending: only Cancel (the queue's rule).
    const remote = item.originDevice !== null || !!retry?.lost;
    return [
      {
        key: `queue:${item.id}`,
        kind: "queued",
        state: failed ? "failed" : "queued",
        actions: failed ? ["retry", "cancel"] : remote ? ["cancel"] : ["sendNow", "cancel"],
        title: item.prompt.split("\n").find((l) => l.trim()) ?? item.prompt,
        projectId: s.projectId,
        sessionId: s.id,
        accountId: s.accountId,
        at: item.runAfter,
        item,
        fromDevice: item.originDevice !== null,
      },
    ];
  });
}

/** How long a finished task stays (`tasks::EXPIRY_MS`). */
const EXPIRY_MS = 60 * 60_000;

/** Rows for the backend's one-shot runs and limits readings. */
function taskRows(state: State): Row[] {
  const now = Date.now();
  // The backend drops expired entries only when its list changes; a quiet hour must not keep them.
  const live = state.tasks.filter((t) => t.endedAt === null || now - t.endedAt < EXPIRY_MS);
  return live.map((task) => {
    const limits = task.kind === "limits";
    return {
      key: `task:${task.id}`,
      kind: limits ? "limits" : "oneShot",
      state: task.state,
      // The limits row is quiet: no actions.
      actions: limits ? [] : task.state === "running" ? ["stop"] : ["dismiss"],
      title: "",
      projectId: limits ? null : task.projectId,
      sessionId: task.sessionId ?? undefined,
      accountId: task.accountId,
      at: task.endedAt ?? task.startedAt,
      task,
    };
  });
}

/** Every background task, grouped: the active project, the others in list order, then Accounts. */
export function backgroundTasks(state: State): Group[] {
  const shown = onScreen(state);
  const rows = [
    ...sessionRows(state, shown),
    ...terminalRows(state, shown),
    ...queueRows(state),
    ...taskRows(state),
  ];
  const order = [
    state.activeProject,
    ...state.projects.map((p) => p.id).filter((id) => id !== state.activeProject),
    null,
  ];
  return order.flatMap((projectId) => {
    const list = rows
      .filter((r) => r.projectId === projectId)
      // Stable: same-rank rows keep their order, except queued prompts, soonest first.
      .sort(
        (x, y) =>
          RANK[x.state] - RANK[y.state] || (x.state === "queued" ? (x.at ?? 0) - (y.at ?? 0) : 0),
      );
    return list.length ? [{ projectId, rows: list }] : [];
  });
}

/** The tab's badge: how many rows run or need you (never the limits rows), and whether any needs you. */
export function badge(state: State): { count: number; needs: boolean } {
  const rows = backgroundTasks(state)
    .flatMap((g) => g.rows)
    .filter((r) => r.kind !== "limits" && (r.state === "running" || r.state === "needs"));
  return { count: rows.length, needs: rows.some((r) => r.state === "needs") };
}
