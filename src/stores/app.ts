/**
 * The app's state: accounts, projects, sessions and every session's events,
 * each project's pane layout, terminals and saved commands, plus the actions
 * the window calls. Components read this store and call its
 * actions; only this file talks to the backend API.
 */
import { listen } from "@tauri-apps/api/event";
import { Channel } from "@tauri-apps/api/core";
import { useRef } from "react";
import { create } from "zustand";
import * as api from "../lib/api";
import i18n from "../i18n";
import type {
  Account,
  AccountStatus,
  AgentEvent,
  ApiError,
  ClientKind,
  DiffCounts,
  GitStatus,
  GitTarget,
  PermissionDecision,
  ChunkAction,
  ConflictFile,
  FileDiff,
  Side,
  Project,
  QueueItem,
  QueueWindow,
  SavedCommand,
  Session,
  SessionPatch,
  SidebarSection,
  Task,
  NewTeam,
  Team,
  TeamRole,
  UsageSnapshot,
} from "../lib/api";
import { fromStored, type TimedEvent } from "../features/chat/transcript";
import { commentsPrompt, type ReviewComment } from "../features/review/prompt";
import { terminals, type Opener } from "../features/terminals/registry";
import type { Address } from "../features/browser/urls";
import { limitsReached, send as notify } from "../features/notifications/notify";
import { useSettings } from "./settings";
import {
  close,
  DEFAULT_TABS,
  fill,
  newTab,
  parseTabs,
  update,
  type ItemKind,
  type PanelTab,
  type ProjectTabs,
} from "./tabs";
import {
  EMPTY_LAYOUT,
  parseLayout,
  place,
  resize,
  sameThing,
  toStored,
  type LayoutKind,
  type PaneContent,
  type ProjectLayout,
  closePane,
  dropInto,
} from "./layout";

/** The layout one pane bigger, for "Open as chat" when every pane is taken. */
const NEXT_KIND: Partial<Record<LayoutKind, LayoutKind>> = {
  single: "two",
  two: "three",
  three: "grid",
};

/** Where a message goes: an existing session, or a project's draft (creates the session). */
export type SendTarget = { sessionId: string } | { draftProjectId: string };

/** Options for the session the next message creates. */
export type Draft = {
  accountId: string | null;
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
  /** Work in a new git worktree; null = the default (see `worktreeDefault`). */
  useWorktree: boolean | null;
};

/** The store's data. */
export type State = {
  /** Whether the backend opened its database. */
  ready: "loading" | "ok" | ApiError;
  accounts: Account[];
  status: Record<string, AccountStatus | "unknown">;
  usage: Record<string, UsageSnapshot | null>;
  projects: Project[];
  /** Sessions by project id. */
  sessions: Record<string, Session[]>;
  /** Sidebar sections by project id, in order. */
  sections: Record<string, SidebarSection[]>;
  /** Active teams by project id. */
  teams: Record<string, Team[]>;
  /** Events by session id; a key exists once the session's history is loaded. */
  events: Record<string, TimedEvent[]>;
  /** The project whose panes are on screen. */
  activeProject: string | null;
  /** Pane layouts by project id; a project without one shows a single empty pane. */
  layouts: Record<string, ProjectLayout>;
  /** Open shells by project id (they live until closed, not across restarts). */
  terminalsByProject: Record<string, { id: string }[]>;
  /** Saved commands by project id. */
  commands: Record<string, SavedCommand[]>;
  /** Whether each registry terminal (`terminal:`, `command:`, `cli:` key) is running. */
  running: Record<string, boolean>;
  draft: Draft;
  /** Git status per target (`targetKey`); null = not a repository. */
  git: Record<string, GitStatus | null | "loading">;
  /** The last failed git action per target, shown in the Changes panel. */
  gitOutput: Record<string, ApiError>;
  /** Lines changed in each project's own folder (by project id), and in each worktree
   * session's worktree against its base (by `targetKey`, `s:<id>`); null = not a repository. */
  counts: Record<string, DiffCounts | null>;
  /** Whether the right (Changes) panel is open. */
  rightPanel: boolean;
  /** The right panel's tabs by project id; a project without any shows `DEFAULT_TABS`. */
  panelTabs: Record<string, ProjectTabs>;
  /** Local addresses each project's terminals printed, newest first (memory only). */
  addresses: Record<string, Address[]>;
  /** A chat to scroll to one of its events (a search hit), until the chat has done it. */
  jump: { sessionId: string; index: number } | null;
  /** Which screen fills the window: the work grid, the plugin marketplace or the limits. */
  screen: "work" | "review";
  /** The last failed action, shown in the error bar until dismissed. */
  error: ApiError | null;
  /** Text a session's composer starts with ("Continue here" puts its summary there). */
  prefill: Record<string, string>;
  /** Each account's `/` commands as its CLI last reported them (memory only). */
  cliCommands: Record<string, { names: string[]; skills: string[] }>;
  /** Models and modes a CLI offers (OpenCode), by account; Claude uses Nexum's own lists. */
  cliOptions: Record<string, { models: string[]; modes: string[] }>;
  /** Session whose "Continue here" or "Hand off" summary is being made. */
  continuing: string | null;
  /**
   * The side chat shown beside each main chat (keyed by `sideKey`): its id,
   * or null for a blank one ("New side chat"). Missing = the newest one.
   */
  sideChats: Record<string, string | null>;
  /** The two chats a compare sends to, while its bar is open. In memory only. */
  compare: { projectId: string; ids: [string, string] } | null;
  /** Queued prompts on every device, soonest first. */
  queue: QueueItem[];
  /**
   * Queued sends that failed here: when, and the chat a continued send
   * already made (so a retry neither waits for nor pays another summary).
   */
  /** The Review screen: its folder, the selected file and that file's chunks. */
  review: {
    target: GitTarget;
    path: string | null;
    diff: FileDiff | null;
    /** The selected file's conflicts, when it is conflicted (code U). */
    conflict: ConflictFile | null;
  } | null;
  /** The PR opened for a session's worktree branch, by session id. */
  // shortcut: in memory only, lost on restart; upgrade by asking `gh pr view` when the card shows.
  prUrls: Record<string, string>;
  /** The landing action (Open PR, Merge) running for a session's worktree, by session id. */
  landing: Record<string, "pr" | "merge">;
  /** Review comments not sent yet, per target (`targetKey`). */
  reviewComments: Record<string, ReviewComment[]>;
  queueRetry: Record<
    string,
    { failedAt: number; sessionId?: string; text?: string; lost?: boolean }
  >;
  /** The backend's background tasks (one-shot runs, limits readings), as `tasks://changed` sent them. */
  tasks: Task[];
};

/** What the window can do. */
export type Actions = {
  load(): Promise<void>;
  /** Shows `content` in the focused pane of its project, which becomes the active one. */
  open(content: PaneContent): Promise<void>;
  /** Re-reads every project's teams. */
  refreshTeams(): Promise<void>;
  /** Creates a team and opens it; false when the backend refused. */
  createTeam(newTeam: NewTeam): Promise<boolean>;
  /** Shows a team's three agents side by side, the Planner focused. */
  openTeam(team: Team): void;
  /** Sends a pending hand-over (to another agent / with edited text when given). */
  sendHandOver(id: string, to?: TeamRole, text?: string): Promise<void>;
  /** Drops a pending hand-over. */
  dismissHandOver(id: string): Promise<void>;
  /** Opens a session's chat at stored message `seq` (from a search hit). */
  openAt(sessionId: string, seq: number): Promise<void>;
  /** Forgets the jump once the chat has scrolled. */
  clearJump(): void;
  /** Loads a session's stored history once (a side chat shown in the panel, not in a pane). */
  loadHistory(id: string): Promise<void>;
  focusPane(index: number): void;
  setLayoutKind(kind: LayoutKind): void;
  /** Puts `content` in pane `index` of the active project (moving it if shown elsewhere). */
  placeInPane(index: number, content: PaneContent): void;
  /** Drops `content` on pane `index`, splitting the area beside it (before or `after`) up to 2 × 2. */
  dropInPane(index: number, content: PaneContent, after: boolean): void;
  /** Closes pane `index`; the others close up. */
  clearPane(index: number): void;
  openTerminal(projectId: string): Promise<void>;
  closeTerminal(id: string): Promise<void>;
  addCommand(projectId: string, command: string): Promise<boolean>;
  removeCommand(id: string): Promise<void>;
  /** Starts the command unless it is running, then shows it. */
  runCommand(id: string): Promise<void>;
  stopCommand(id: string): Promise<void>;
  /** Opens the session in the CLI view (the real CLI in a terminal). */
  openCli(sessionId: string): Promise<void>;
  /** Ends the CLI view and goes back to the chat. */
  closeCli(sessionId: string): Promise<void>;
  /** Sends a message (creating the session from the draft first). False when it failed. */
  send(target: SendTarget, text: string, attachments?: api.AttachmentSource[]): Promise<boolean>;
  answer(sessionId: string, requestId: string, decision: PermissionDecision): Promise<void>;
  stop(sessionId: string): Promise<void>;
  /** Changes a session's options, or the draft's when `sessionId` is null. */
  setOptions(sessionId: string | null, p: Partial<Draft>): Promise<void>;
  addProject(): Promise<void>;
  /** Forgets a project and its chats on every device (the folder stays). */
  removeProject(projectId: string): Promise<void>;
  /** Picks this device's folder for a synced project that has none. */
  chooseFolder(projectId: string): Promise<void>;
  /** Continues a session from another device in a new session on `accountId`. */
  continueHere(sessionId: string, accountId: string): Promise<void>;
  /** Hands a session to another account (any CLI): opens the new chat with its summary. */
  /** Hands a chat to another account; `model`, when given, is set on the new chat. */
  handOff(sessionId: string, accountId: string, model?: string | null): Promise<void>;
  /** Opens two new chats side by side, one per account, and sends `text` to both. */
  startCompare(projectId: string, accountIds: [string, string], text: string): Promise<boolean>;
  /** Sends `text` to both compared chats. */
  sendBoth(text: string): Promise<void>;
  /** Stops both compared chats. */
  stopBoth(): Promise<void>;
  /** Closes the compare bar; the two chats stay as ordinary chats. */
  closeCompare(): void;
  /** Adds a Claude account; null when it failed. */
  addAccount(
    client: ClientKind,
    name: string,
    color: string,
    useDefaultLogin: boolean,
  ): Promise<Account | null>;
  updateAccount(id: string, name: string, color: string, icon: string | null): Promise<void>;
  removeAccount(id: string): Promise<void>;
  refreshAccount(id: string): Promise<void>;
  dismissError(): void;
  refreshGit(target: GitTarget): Promise<void>;
  /** Refreshes one project's counts, or every project's. */
  refreshCounts(projectId?: string): Promise<void>;
  /** Commits every change. False when git refused (its text is in `gitOutput`). */
  commit(target: GitTarget, message: string): Promise<boolean>;
  pull(target: GitTarget): Promise<boolean>;
  push(target: GitTarget): Promise<boolean>;
  initGit(projectId: string): Promise<void>;
  /** A commit message from the session's CLI; null when it failed. */
  writeMessage(sessionId: string): Promise<string | null>;
  deleteWorktree(sessionId: string): Promise<void>;
  toggleRightPanel(): void;
  /** Opens a menu item: in the active tab when it is a menu, else in a new tab. */
  openPanelItem(kind: ItemKind): void;
  selectPanelTab(id: string): void;
  /** Closes a tab of the active project (and a Terminal tab's shells). */
  closePanelTab(id: string): void;
  /**
   * A menu item's shortcut: switches to an open tab of that kind, else opens
   * one; closes the panel when that kind's tab is already shown (except Side
   * chat, whose second press moves focus instead; see `SideChatTab`).
   */
  panelShortcut(kind: ItemKind): void;
  /** Shows project `projectId`'s panel tab `tabId` (a Terminal tab's shell, from Background tasks). */
  showPanelTab(projectId: string, tabId: string): void;
  /** Kills a terminal (shell, saved command or panel shell) by its registry key. */
  killTerminal(key: string): Promise<void>;
  /** Stops a running one-shot (Background tasks' Stop). */
  stopTask(id: string): Promise<void>;
  /** Removes a finished task's row. */
  dismissTask(id: string): Promise<void>;
  /** Sends from the side composer of main chat `key` (`sideKey`), creating the
   * side chat with `options` on the first message. False when it failed. */
  sendSide(
    key: string,
    options: Omit<Draft, "useWorktree"> & { accountId: string },
    text: string,
    attachments?: api.AttachmentSource[],
  ): Promise<boolean>;
  /** "New side chat": main chat `key` shows a blank side chat (the old one stays in history). */
  newSideChat(key: string): void;
  /** "Ask about this chat": a summary of main chat `sessionId` by `accountId`'s CLI; sends nothing. */
  sideContext(sessionId: string, accountId: string): Promise<string | undefined>;
  /** "Open as chat": the side chat becomes an ordinary chat, shown in a free pane (else the focused one). */
  openAsChat(sessionId: string): Promise<void>;
  /** A chat-menu change (rename, pin, unread, archive, section, nest, keep awake). */
  updateSession(sessionId: string, patch: SessionPatch): Promise<void>;
  /** Deletes a chat and its messages; `removeWorktree` also removes its own worktree. */
  deleteSession(sessionId: string, removeWorktree: boolean): Promise<void>;
  /** "Fork": opens a new chat that starts with this one's conversation. */
  forkSession(sessionId: string): Promise<void>;
  createSection(projectId: string, name: string): Promise<SidebarSection | undefined>;
  renameSection(projectId: string, id: string, name: string): Promise<void>;
  /** Deletes a section; its chats go back to the project. */
  deleteSection(projectId: string, id: string): Promise<void>;
  /** What a browser tab's page reported (its address, its title) or the user picked. */
  setBrowserPage(
    projectId: string,
    tabId: string,
    page: { url?: string; title?: string | null },
  ): void;
  /** Shows `path` of `target` in its tab (opening the panel), over the chat, never instead of it. */
  openPreview(target: GitTarget, path: string): void;
  /** Starts a Terminal tab's shell in the target's folder (once; it keeps running). */
  startPanelShell(target: GitTarget, tabId: string): Promise<void>;
  /** Opens the right panel on its Changes tab ("Open diff"). */
  showChanges(): void;
  /** Shows the work grid or the plugin marketplace. */
  setScreen(screen: State["screen"]): void;
  refreshQueue(): Promise<void>;
  /** Queues `text` in a session until `runAfter`. False when it failed. */
  queuePrompt(
    sessionId: string,
    text: string,
    window: QueueWindow,
    runAfter: number,
  ): Promise<boolean>;
  cancelQueued(id: string): Promise<void>;
  /**
   * Claims and sends a queued prompt now. A chat from another device goes on
   * in a new chat here, as "Continue here" does, with the summary first.
   * After a failure the runner waits `RETRY_MS`; `now` ("Send now") doesn't.
   */
  sendQueued(item: QueueItem, now?: boolean): Promise<void>;
  /** Opens the Review screen for `target`, on `path` or its first changed file. */
  openReview(target: GitTarget, path?: string): Promise<void>;
  selectReviewFile(path: string): Promise<void>;
  closeReview(): void;
  /** Keeps, unkeeps or undoes one chunk of the reviewed file. */
  reviewChunk(patch: string, action: ChunkAction): Promise<void>;
  /** Keeps or undoes the whole reviewed file. */
  reviewWholeFile(undo: boolean): Promise<void>;
  addComment(c: ReviewComment): void;
  removeComment(index: number): void;
  discardComments(): void;
  /** Sends the comments to the reviewed chat as one prompt; clears them when it went out. */
  sendComments(): Promise<void>;
  /** Merges a session's worktree into its project folder; opens Review on conflicts.
   * Does nothing while another landing action runs for the session. */
  mergeWorktree(sessionId: string): Promise<void>;
  /** Pushes a session's worktree branch and opens a PR with gh; does nothing while
   * another landing action runs for the session. */
  openPr(sessionId: string): Promise<void>;
  /** Pull with a merge commit; opens Review on conflicts. */
  pullMerge(target: GitTarget): Promise<void>;
  /** Resolves conflict `index` of the reviewed file (null: the whole file). */
  resolveConflict(index: number | null, side: Side): Promise<void>;
  /** Brings the reviewed file's conflicts back. */
  restartConflicts(): Promise<void>;
  /** Marks the reviewed conflicted file resolved as it is now. */
  markResolved(): Promise<void>;
  /** Commits (abort false) or aborts the target's merge, then leaves Review. */
  endMerge(target: GitTarget, abort: boolean): Promise<void>;
};

/** Where the right panel's open/closed choice is kept. */
const RIGHT_PANEL_KEY = "nexum.rightPanel";
/** Where the right panel's tabs are kept (by project id). */
const TABS_KEY = "nexum.panelTabs";
/** The registry keys of each Terminal tab's shells (one per folder it was shown for), by tab id. */
const panelShells = new Map<string, Set<string>>();

/** The state before `load`, also used by tests to reset the store. */
export const initialState: State = {
  ready: "loading",
  accounts: [],
  status: {},
  usage: {},
  projects: [],
  sessions: {},
  sections: {},
  teams: {},
  events: {},
  activeProject: null,
  layouts: {},
  terminalsByProject: {},
  commands: {},
  running: {},
  draft: { accountId: null, model: null, effort: null, permissionMode: null, useWorktree: null },
  git: {},
  gitOutput: {},
  counts: {},
  rightPanel: localStorage.getItem(RIGHT_PANEL_KEY) !== "false",
  panelTabs: parseTabs(localStorage.getItem(TABS_KEY)),
  addresses: {},
  jump: null,
  screen: "work",
  error: null,
  prefill: {},
  cliCommands: {},
  cliOptions: {},
  continuing: null,
  sideChats: {},
  compare: null,
  queue: [],
  queueRetry: {},
  tasks: [],
  review: null,
  reviewComments: {},
  prUrls: {},
  landing: {},
};

/** How long the runner waits before retrying a queued send that failed. */
const RETRY_MS = 5 * 60_000;
/** Extra wait after a reset, so a send doesn't race the provider's own reset or clock skew. */
const RESET_MARGIN_MS = 60_000;

/** Whether the compare bar shows: a compare is open and both its chats are
 * in the active project's panes. Its chats then send from the bar. */
export function compareOpen(state: State): boolean {
  const c = state.compare;
  if (!c || c.projectId !== state.activeProject) return false;
  const panes = activeLayout(state).panes;
  return c.ids.every((id) => panes.some((p) => p?.kind === "session" && p.id === id));
}

/** The accounts a new chat session may use: Claude and OpenCode have chat adapters. */
export function chatAccounts(accounts: Account[]): Account[] {
  return accounts.filter((a) => a.client === "claude" || a.client === "open_code");
}

/** The accounts Compare may use: still Claude only. */
export function claudeAccounts(accounts: Account[]): Account[] {
  return accounts.filter((a) => a.client === "claude");
}

/** The key a git target's state is stored under. */
export function targetKey(target: GitTarget): string {
  return "sessionId" in target ? `s:${target.sessionId}` : `p:${target.projectId}`;
}

/** The address a browser tab shows: its own, else the newest its project's terminals printed. */
export function shownAddress(state: State, projectId: string, url: string | null): string | null {
  return url ?? state.addresses[projectId]?.[0]?.url ?? null;
}

/** A project's right panel tabs. */
export function tabsOf(state: State, projectId: string | null): ProjectTabs {
  return (projectId && state.panelTabs[projectId]) || DEFAULT_TABS;
}

/** The right panel's shown tab, for the active project. */
export function activeTab(state: State): PanelTab {
  const p = tabsOf(state, state.activeProject);
  return p.tabs.find((t) => t.id === p.active) ?? p.tabs[0];
}

/** What the right panel shows: the focused session, else the active project. */
export function panelTarget(state: State): GitTarget | null {
  const c = focusedContent(state);
  if (c?.kind === "session" && findSession(state, c.id)) return { sessionId: c.id };
  if (c?.kind === "draft") return { projectId: c.projectId };
  return state.activeProject ? { projectId: state.activeProject } : null;
}

/**
 * Whose side chat the Side chat tab shows: the focused chat's id, else (a
 * draft, a terminal, an empty pane) `p:<project>`; null without a project.
 */
export function sideKey(state: State): string | null {
  const c = focusedContent(state);
  if (c?.kind === "session" && findSession(state, c.id)) return c.id;
  return state.activeProject ? `p:${state.activeProject}` : null;
}

/** The side chat shown for `key`: the one picked, else the main chat's newest; null = blank. */
export function shownSideChat(state: State, key: string): Session | null {
  const picked = state.sideChats[key];
  if (picked !== undefined) return (picked && findSession(state, picked)) || null;
  const main = findSession(state, key);
  const list = main ? (state.sessions[main.projectId] ?? []) : [];
  return list.filter((x) => x.parentSessionId === key).pop() ?? null;
}

/** Whether a session has a live CLI: chatting (running or idle) or in the CLI view. */
export function isBusy(state: State, session: Session): boolean {
  return (
    session.status === "running" ||
    session.status === "idle" ||
    !!state.running[`cli:${session.id}`]
  );
}

/** Whether some session of the project (other than `except`) has a live CLI. */
export function anotherActive(state: State, projectId: string, except?: string): boolean {
  return (state.sessions[projectId] ?? []).some((s) => s.id !== except && isBusy(state, s));
}

/** Whether the project is a repository with a commit to branch a worktree from. */
export function canWorktree(state: State, projectId: string): boolean {
  const st = state.git[`p:${projectId}`];
  return typeof st === "object" && !!st?.hasCommits;
}

/** Whether the project is known to have no worktree to give (no repository, or no commit yet). */
export function noRepo(state: State, projectId: string): boolean {
  const st = state.git[`p:${projectId}`];
  return st === null || (typeof st === "object" && !st.hasCommits);
}

/** A new session gets a worktree by default when another one is active and
 * the project can have worktrees. */
export function worktreeDefault(state: State, projectId: string): boolean {
  return anotherActive(state, projectId) && canWorktree(state, projectId);
}

/** A session found in any project. */
export function findSession(state: State, id: string): Session | undefined {
  for (const list of Object.values(state.sessions)) {
    const s = list.find((x) => x.id === id);
    if (s) return s;
  }
}

/** The active project's layout. */
export function activeLayout(state: State): ProjectLayout {
  return (state.activeProject && state.layouts[state.activeProject]) || EMPTY_LAYOUT;
}

/** What the active project's focused pane shows. */
export function focusedContent(state: State): PaneContent {
  const l = activeLayout(state);
  return l.panes[l.focus] ?? null;
}

/** The project a pane's content belongs to, if it still exists. */
function projectOf(state: State, c: PaneContent): string | undefined {
  if (!c) return undefined;
  if (c.kind === "draft") return c.projectId;
  if (c.kind === "session") return findSession(state, c.id)?.projectId;
  const lists = c.kind === "terminal" ? state.terminalsByProject : state.commands;
  return Object.entries(lists).find(([, list]) => list.some((x) => x.id === c.id))?.[0];
}

/** The app store. */
export const useApp = create<State & Actions>()((set, get) => {
  /** Targets whose `gitOutput` came from reading the status (a later read clears it). */
  const statusErrors = new Set<string>();
  /** Sessions whose history is being fetched, so a second select does not load it twice. */
  const loading = new Set<string>();

  /** Runs an action; a rejection lands in the error bar instead of throwing. */
  async function attempt<T>(run: () => Promise<T>): Promise<T | undefined> {
    try {
      return await run();
    } catch (e) {
      // A run the user stopped from Background tasks is no error to report.
      if ((e as ApiError).code !== "task.stopped") set({ error: e as ApiError });
      return undefined;
    }
  }

  /** Re-reads a project's sessions (status, cli id, options). */
  async function refreshSessions(projectId: string) {
    const list = await attempt(() => api.sessionsList(projectId));
    if (list) set((s) => ({ sessions: { ...s.sessions, [projectId]: list } }));
  }

  /** Re-reads a project's sidebar sections. */
  async function refreshSections(projectId: string) {
    const list = await attempt(() => api.sectionsList(projectId));
    if (list) set((s) => ({ sections: { ...s.sections, [projectId]: list } }));
  }

  /** Loads a session's stored history once. */
  async function loadHistory(id: string) {
    if (id in get().events || loading.has(id)) return;
    loading.add(id);
    const history = await attempt(() => api.sessionsMessages(id)).finally(() => loading.delete(id));
    if (!history) return;
    // Keep any live event that arrived while the history was loading.
    set((s) => ({
      events: { ...s.events, [id]: [...fromStored(history), ...(s.events[id] ?? [])] },
    }));
    // So `/` works after a restart, before the account runs again (a live list wins).
    const started = [...history].reverse().find((m) => m.event.type === "session_started")?.event;
    if (started) rememberCommands(id, started, true);
  }

  /** Keeps the account's `/` commands from a start-up event; `ifMissing` keeps a newer list. */
  function rememberCommands(sessionId: string, event: AgentEvent, ifMissing = false) {
    if (event.type !== "session_started" || !event.commands) return;
    const accountId = findSession(get(), sessionId)?.accountId;
    if (!accountId || (ifMissing && get().cliCommands[accountId])) return;
    const list = { names: event.commands, skills: event.skills ?? [] };
    set((s) => ({ cliCommands: { ...s.cliCommands, [accountId]: list } }));
    if (event.models?.length) {
      const offered = { models: event.models, modes: event.modes ?? [] };
      set((s) => ({ cliOptions: { ...s.cliOptions, [accountId]: offered } }));
    }
  }

  /** Replaces a project's layout and saves it (one small row, so no debounce). */
  function setLayout(projectId: string, change: (l: ProjectLayout) => ProjectLayout) {
    const before = get().layouts[projectId] ?? EMPTY_LAYOUT;
    const next = change(before);
    set((s) => ({ layouts: { ...s.layouts, [projectId]: next } }));
    const stored = toStored(next);
    if (JSON.stringify(stored) !== JSON.stringify(toStored(before)))
      void attempt(() => api.layoutsSave({ projectId, ...stored }));
  }

  /**
   * Replaces a project's right panel tabs (the active project's by default),
   * saves them, and opens the panel unless `open` is false.
   */
  function editTabs(
    change: (p: ProjectTabs) => ProjectTabs,
    projectId = get().activeProject,
    open = true,
  ) {
    if (!projectId) return;
    const panelTabs = { ...get().panelTabs, [projectId]: change(tabsOf(get(), projectId)) };
    localStorage.setItem(TABS_KEY, JSON.stringify(panelTabs));
    if (open) localStorage.setItem(RIGHT_PANEL_KEY, "true");
    set(open ? { panelTabs, rightPanel: true } : { panelTabs });
  }

  /** Switches to the active project's first tab of `kind`, or opens one. */
  function showKind(kind: ItemKind) {
    const open = tabsOf(get(), get().activeProject).tabs.find((t) => t.kind === kind);
    editTabs((p) => (open ? { ...p, active: open.id } : fill(p, newTab(kind))));
  }

  /** Applies `change` to every pane of every project, saving the layouts it alters. */
  function mapPanes(change: (p: PaneContent) => PaneContent) {
    for (const [projectId, l] of Object.entries(get().layouts)) {
      if (l.panes.some((p) => change(p) !== p))
        setLayout(projectId, (x) => ({ ...x, panes: x.panes.map(change) }));
    }
  }

  /** Sets which view the panes showing a session use. */
  function setView(sessionId: string, view: "chat" | "cli") {
    mapPanes((p) =>
      p?.kind === "session" && p.id === sessionId && p.view !== view ? { ...p, view } : p,
    );
  }

  /** Empties every pane that shows `content`. */
  function clearEverywhere(content: PaneContent) {
    mapPanes((p) => (sameThing(p, content) ? null : p));
  }

  /** A session whose CLI view is still running always shows in it: its chat cannot send. */
  function liveView(content: PaneContent): PaneContent {
    if (content?.kind !== "session" || !terminals.isRunning(`cli:${content.id}`)) return content;
    return { ...content, view: "cli" };
  }

  /** Wraps an opener so a failure to start also reaches the error bar. */
  function reported(open: Opener): Opener {
    return (c, r, ch) =>
      open(c, r, ch).catch((e: ApiError) => {
        set({ error: e });
        throw e;
      });
  }

  // Terminal starts and exits from the registry. A CLI view whose CLI ended
  // (the user quit it, or it crashed) hands its pane back to the chat.
  terminals.subscribe((key, isRunning, code) => {
    set((s) => ({ running: { ...s.running, [key]: isRunning } }));
    // `code` is set only when the program ended by itself (not killed by Nexum).
    if (!isRunning && code !== undefined) terminalFinished(key, code);
    if (isRunning || !key.startsWith("cli:")) return;
    const sessionId = key.slice(4);
    setView(sessionId, "chat");
    const session = findSession(get(), sessionId);
    if (session) void refreshSessions(session.projectId);
  });

  /** Notifies that a shell or saved command (not a CLI view) exited. */
  function terminalFinished(key: string, code: number | null) {
    const [kind, id] = key.split(":");
    if (kind !== "terminal" && kind !== "command") return;
    const s = get();
    const command = Object.values(s.commands)
      .flat()
      .find((c) => c.id === id);
    const projectId =
      command?.projectId ??
      Object.entries(s.terminalsByProject).find(([, list]) => list.some((t) => t.id === id))?.[0];
    const project = s.projects.find((p) => p.id === projectId)?.name ?? "";
    notify(
      "terminal",
      i18n.t("notify.terminalTitle", { project }),
      i18n.t("notify.terminalBody", {
        name: command?.command ?? i18n.t("notify.shell"),
        code: code ?? "?",
      }),
    );
  }

  /** Limit windows already reported, so each is reported once. */
  const limitsSeen = new Set<string>();
  /** Sessions whose turn just hit a limit: their failed turn_end isn't reported again. */
  const limitedSessions = new Set<string>();

  /** Sends the notifications a live event calls for. */
  function notifyFor(sessionId: string, event: AgentEvent) {
    const session = findSession(get(), sessionId);
    if (!session) return;
    const account = get().accounts.find((a) => a.id === session.accountId)?.name ?? "";
    if (event.type === "permission_request") {
      // Nexum answers "Always allow" requests itself right after; only an
      // unanswered one is worth interrupting for.
      setTimeout(() => {
        if (!findSession(get(), sessionId)) return; // deleted meanwhile
        const list = get().events[sessionId] ?? [];
        const at = list.findIndex(
          (t) => t.event.type === "permission_request" && t.event.id === event.id,
        );
        // Answered, or the turn ended (Stop, exit): nothing is waiting any more.
        const settled = list
          .slice(at + 1)
          .some(
            (t) =>
              (t.event.type === "permission_answered" && t.event.id === event.id) ||
              t.event.type === "turn_end" ||
              t.event.type === "exited",
          );
        if (!settled)
          notify(
            "permission",
            i18n.t("notify.permissionTitle", { account }),
            i18n.t("notify.permissionBody", { title: session.title, tool: event.tool }),
          );
      }, 1500);
    } else if (event.type === "turn_end") {
      // A turn cut short by a limit was already announced by "Limit reached".
      const limited = limitedSessions.delete(sessionId);
      if (!event.is_error) notify("reply", i18n.t("queue.replyReady"), session.title);
      else if (!limited)
        notify("failure", i18n.t("notify.failedTitle", { account }), session.title);
    } else if (event.type === "usage") {
      for (const r of limitsReached(session.accountId, event, limitsSeen)) {
        limitedSessions.add(sessionId);
        const limit = i18n.t(`notify.${r.window}`);
        const time = r.resetsAt
          ? new Date(r.resetsAt).toLocaleString(i18n.language, {
              weekday: "short",
              hour: "2-digit",
              minute: "2-digit",
            })
          : null;
        notify(
          "failure",
          i18n.t("notify.limitTitle", { account }),
          time ? i18n.t("notify.resets", { limit, time }) : limit,
        );
      }
    }
  }

  /** Whether `load` already listens for session events from the phone. */
  let remoteListening = false;
  /** Whether `load` already listens for team changes. */
  let teamsListening = false;
  /** Whether `load` already listens for background limits readings. */
  let usageListening = false;
  /** Whether `load` already listens for background task changes. */
  let tasksListening = false;

  /** Stores one live event for its own session, whichever session is on screen. */
  function onEvent(sessionId: string, event: AgentEvent) {
    // `openCli` adds its divider itself; the live copy would duplicate it.
    if (event.type === "cli_view") return;
    set((s) => {
      const list = s.events[sessionId] ?? [];
      const last = list[list.length - 1];
      const at = Date.now();
      // A reply streams as thousands of small pieces: joined into one event,
      // the list stays short (the transcript joins them the same way, and
      // stored history already has them joined).
      const next =
        event.type === "text_delta" && last?.event.type === "text_delta"
          ? [...list.slice(0, -1), { event: { ...event, text: last.event.text + event.text }, at }]
          : [...list, { event, at }];
      return { events: { ...s.events, [sessionId]: next } };
    });
    rememberCommands(sessionId, event);
    notifyFor(sessionId, event);
    // These change what the backend knows about the session or the account.
    if (event.type === "user_message" || event.type === "turn_end" || event.type === "exited") {
      const session = findSession(get(), sessionId);
      if (!session) return;
      void refreshSessions(session.projectId);
      if (event.type !== "user_message") void get().refreshAccount(session.accountId);
      // The agent may have changed files.
      if (event.type === "turn_end") {
        void get().refreshGit({ sessionId });
        void get().refreshCounts(session.projectId);
        // A reply that ended out of sight waits as unread until the chat is opened.
        const shown = focusedContent(get());
        if (!(shown?.kind === "session" && shown.id === sessionId) && !session.unread)
          void attempt(() => api.sessionsUpdate(sessionId, { unread: true })).then(() =>
            refreshSessions(session.projectId),
          );
      }
    }
  }

  /** Queued items being sent right now. */
  const sendingQueued = new Set<string>();

  /** Claims and sends one queued item; on failure records it in `queueRetry`. */
  async function sendQueuedOnce(
    item: QueueItem,
    retry: State["queueRetry"][string] | undefined,
    manual: boolean,
  ) {
    const session = findSession(get(), item.sessionId);
    if (!session) return;
    let won: boolean;
    try {
      won = await api.queueClaim(item.id);
    } catch (e) {
      // Offline: the runner retries quietly; only a click shows the error.
      if (manual) set({ error: e as ApiError });
      return failed(item.id, {});
    }
    // Another device is sending it: show that on the card and stop asking.
    if (!won) return failed(item.id, { lost: true });
    let target = retry?.sessionId ?? session.id;
    let text = retry?.text ?? item.prompt;
    if (session.originDevice !== null && !retry?.sessionId) {
      const r = await attempt(() => api.sessionsContinueHere(session.id, session.accountId));
      if (!r) return failed(item.id, {});
      const p = r.session.projectId;
      set((s) => ({
        sessions: { ...s.sessions, [p]: [...(s.sessions[p] ?? []), r.session] },
        events: { ...s.events, [r.session.id]: [] },
      }));
      target = r.session.id;
      text = `${r.text}\n\n${item.prompt}`;
    }
    if (!(await get().send({ sessionId: target }, text)))
      return failed(item.id, target === session.id ? {} : { sessionId: target, text });
    await attempt(() => api.queueRemove(item.id));
    set((s) => {
      const queueRetry = { ...s.queueRetry };
      delete queueRetry[item.id];
      return { queueRetry };
    });
    notify("queued", i18n.t("queue.sentTitle"), session.title);
  }

  /** Records a failed queued send, keeping the chat a continued send made. */
  function failed(id: string, keep: { sessionId?: string; text?: string; lost?: boolean }) {
    set((s) => ({ queueRetry: { ...s.queueRetry, [id]: { failedAt: Date.now(), ...keep } } }));
  }

  /** Runs a summarizing call ("Continue here", "Hand off") for `sessionId`
   * and opens the session it made, with the summary in its composer. */
  async function summarized(
    sessionId: string,
    run: () => Promise<{ session: Session; text: string }>,
  ) {
    set({ continuing: sessionId });
    const r = await attempt(run);
    set({ continuing: null });
    if (!r) return;
    const p = r.session.projectId;
    set((s) => ({
      sessions: { ...s.sessions, [p]: [...(s.sessions[p] ?? []), r.session] },
      events: { ...s.events, [r.session.id]: [] },
      prefill: { ...s.prefill, [r.session.id]: r.text },
    }));
    await get().open({ kind: "session", id: r.session.id, view: "chat" });
    return r.session;
  }

  /** Creates the draft's session; undefined when the draft is incomplete or creation failed. */
  async function createFromDraft(projectId: string, text: string): Promise<Session | undefined> {
    const { draft, accounts } = get();
    const account = accounts.find((a) => a.id === draft.accountId);
    if (!account) return undefined;
    const title = (text.split("\n").find((l) => l.trim()) ?? "").trim().slice(0, 60);
    const session = await attempt(() =>
      api.sessionsCreate({
        projectId,
        accountId: account.id,
        client: account.client,
        title,
        model: draft.model,
        effort: draft.effort,
        permissionMode: draft.permissionMode,
        // The draft is shared by every project: a choice made elsewhere can't force one here.
        useWorktree:
          canWorktree(get(), projectId) && (draft.useWorktree ?? worktreeDefault(get(), projectId)),
      }),
    );
    if (!session) return undefined;
    set((s) => ({
      sessions: { ...s.sessions, [projectId]: [...(s.sessions[projectId] ?? []), session] },
      events: { ...s.events, [session.id]: [] },
    }));
    // The draft's pane becomes the new session's pane.
    const content: PaneContent = { kind: "session", id: session.id, view: "chat" };
    const l = get().layouts[projectId] ?? EMPTY_LAYOUT;
    const index = l.panes.findIndex((p) => p?.kind === "draft" && p.projectId === projectId);
    if (index >= 0) setLayout(projectId, (x) => place(x, index, content));
    else await get().open(content);
    return session;
  }

  /** The project a git target's folder belongs to. */
  function projectOfTarget(target: GitTarget): string | undefined {
    return "projectId" in target
      ? target.projectId
      : findSession(get(), target.sessionId)?.projectId;
  }

  /** Runs a session's landing action unless one already runs for it: `gh pr create` twice opens two PRs. */
  async function landOnce(sessionId: string, which: "pr" | "merge", run: () => Promise<void>) {
    if (get().landing[sessionId]) return;
    set((s) => ({ landing: { ...s.landing, [sessionId]: which } }));
    try {
      await run();
    } finally {
      set((s) => {
        const rest = { ...s.landing };
        delete rest[sessionId];
        return { landing: rest };
      });
    }
  }

  /** Runs a git action; a failure is kept for the panel, a success clears
   * it and refreshes the target's status and its project's counts. */
  async function gitAction(target: GitTarget, run: () => Promise<unknown>): Promise<boolean> {
    const key = targetKey(target);
    try {
      await run();
    } catch (e) {
      statusErrors.delete(key);
      set((s) => ({ gitOutput: { ...s.gitOutput, [key]: e as ApiError } }));
      return false;
    }
    set((s) => {
      const rest = { ...s.gitOutput };
      delete rest[key];
      return { gitOutput: rest };
    });
    const projectId = projectOfTarget(target);
    await Promise.all([
      get().refreshGit(target),
      projectId ? get().refreshCounts(projectId) : undefined,
    ]);
    return true;
  }

  return {
    ...initialState,

    async load() {
      try {
        await api.appStatus();
      } catch (e) {
        set({ ready: e as ApiError });
        return;
      }
      const loaded = await attempt(() => Promise.all([api.accountsList(), api.projectsList()]));
      if (!loaded) return;
      // Hand-overs and team ends come from the backend's watcher.
      if (!teamsListening) {
        teamsListening = true;
        void listen("team://changed", () => void get().refreshTeams());
      }
      // The backend read an account's limits in the background.
      if (!usageListening) {
        usageListening = true;
        void listen<string>("usage://updated", (e) => void get().refreshAccount(e.payload));
      }
      // One-shot runs and limits readings, for Background tasks.
      if (!tasksListening) {
        tasksListening = true;
        void listen<Task[]>("tasks://changed", (e) => set({ tasks: e.payload }));
        void attempt(() => api.tasksList()).then((tasks) => tasks && set({ tasks }));
      }
      // Turns the phone starts stream here, so an open chat shows them live.
      if (!remoteListening) {
        remoteListening = true;
        void listen<{ sessionId: string; event: AgentEvent }>("session://event", (e) =>
          onEvent(e.payload.sessionId, e.payload.event),
        );
      }
      const [accounts, projects] = loaded;
      const perProject = await Promise.all(
        projects.map((p) =>
          Promise.all([
            attempt(() => api.sessionsList(p.id)),
            attempt(() => api.commandsList(p.id)),
            attempt(() => api.layoutsGet(p.id)),
            attempt(() => api.teamsList(p.id)),
            attempt(() => api.sectionsList(p.id)),
          ]),
        ),
      );
      const layouts: Record<string, ProjectLayout> = {};
      projects.forEach((p, i) => {
        const [sessions, commands, layout] = perProject[i];
        layouts[p.id] = parseLayout(layout ?? null, {
          sessions: new Set((sessions ?? []).map((x) => x.id)),
          commands: new Set((commands ?? []).map((x) => x.id)),
        });
      });
      set({
        ready: "ok",
        accounts,
        projects,
        sessions: Object.fromEntries(projects.map((p, i) => [p.id, perProject[i][0] ?? []])),
        commands: Object.fromEntries(projects.map((p, i) => [p.id, perProject[i][1] ?? []])),
        teams: Object.fromEntries(projects.map((p, i) => [p.id, perProject[i][3] ?? []])),
        sections: Object.fromEntries(projects.map((p, i) => [p.id, perProject[i][4] ?? []])),
        layouts,
        // Tabs saved for a project that is gone go with it.
        panelTabs: Object.fromEntries(
          Object.entries(parseTabs(localStorage.getItem(TABS_KEY))).filter(([id]) =>
            projects.some((p) => p.id === id),
          ),
        ),
        activeProject: projects[0]?.id ?? null,
        status: Object.fromEntries(accounts.map((a) => [a.id, "unknown" as const])),
      });
      void get().refreshQueue();
      // Sessions restored into panes need their history.
      for (const l of Object.values(layouts))
        for (const p of l.panes) if (p?.kind === "session") void loadHistory(p.id);
      await Promise.all(accounts.map((a) => get().refreshAccount(a.id)));
    },

    async refreshTeams() {
      const projects = get().projects;
      const lists = await Promise.all(projects.map((p) => attempt(() => api.teamsList(p.id))));
      set((s) => ({
        teams: {
          ...s.teams,
          ...Object.fromEntries(
            projects.flatMap((p, i) => (lists[i] ? [[p.id, lists[i]] as const] : [])),
          ),
        },
      }));
    },

    async createTeam(newTeam) {
      const team = await attempt(() => api.teamCreate(newTeam));
      if (!team) return false;
      await Promise.all([refreshSessions(team.projectId), get().refreshTeams()]);
      get().openTeam(team);
      return true;
    },

    openTeam(team) {
      const panes: PaneContent[] = ["planner", "builder", "reviewer"].map((role) => {
        const id = team.agents.find((a) => a.role === role)?.sessionId;
        return id ? { kind: "session", id, view: "chat" } : null;
      });
      set({ activeProject: team.projectId });
      setLayout(team.projectId, () => ({ kind: "three", panes, focus: 0 }));
      for (const p of panes) if (p?.kind === "session") void loadHistory(p.id);
    },

    async sendHandOver(id, to, text) {
      await attempt(() => api.teamSendHandover(id, to ?? null, text ?? null));
      await get().refreshTeams();
    },

    async dismissHandOver(id) {
      await attempt(() => api.teamDismissHandover(id));
      await get().refreshTeams();
    },

    async openAt(sessionId, seq) {
      // Stored messages load one event each, in order: message `seq` is event `seq - 1`.
      set({ jump: { sessionId, index: seq - 1 } });
      await get().open({ kind: "session", id: sessionId, view: "chat" });
    },

    clearJump() {
      set({ jump: null });
    },

    loadHistory,

    async open(requested) {
      // A side chat shows in its main chat's panel, never in a pane of its own.
      const side = requested?.kind === "session" ? findSession(get(), requested.id) : undefined;
      const main = side?.parentSessionId && findSession(get(), side.parentSessionId);
      if (side && main) {
        set((s) => ({ sideChats: { ...s.sideChats, [main.id]: side.id } }));
        await get().open({ kind: "session", id: main.id, view: "chat" });
        showKind("sidechat");
        return loadHistory(side.id);
      }
      const content = liveView(requested);
      const projectId = projectOf(get(), content);
      if (!projectId) return;
      // Opening something means showing it, whichever screen is up.
      set({ activeProject: projectId, screen: "work" });
      useSettings.getState().close();
      const l = get().layouts[projectId] ?? EMPTY_LAYOUT;
      // Already on screen: focus it as it is (a CLI view stays a CLI view).
      const shown = l.panes.findIndex((p) => sameThing(p, content));
      if (shown >= 0) setLayout(projectId, (x) => ({ ...x, focus: shown }));
      else setLayout(projectId, (x) => place(x, x.focus, content));
      if (content?.kind === "session") {
        // Opening a chat reads it.
        if (findSession(get(), content.id)?.unread)
          void get().updateSession(content.id, { unread: false });
        await loadHistory(content.id);
      }
    },

    focusPane(index) {
      const id = get().activeProject;
      if (id) setLayout(id, (l) => ({ ...l, focus: index }));
    },

    setLayoutKind(kind) {
      const id = get().activeProject;
      if (id) setLayout(id, (l) => resize(l, kind));
    },

    placeInPane(index, dropped) {
      const id = get().activeProject;
      const content = liveView(dropped);
      // Another project's item would sit in two layouts at once.
      if (!id || (content && projectOf(get(), content) !== id)) return;
      setLayout(id, (l) => ({ ...place(l, index, content), focus: index }));
      if (content?.kind === "session") void loadHistory(content.id);
    },

    dropInPane(index, dropped, after) {
      const id = get().activeProject;
      const content = liveView(dropped);
      // Another project's item would sit in two layouts at once.
      if (!id || !content || projectOf(get(), content) !== id) return;
      setLayout(id, (l) => dropInto(l, index, content, after));
      if (content.kind === "session") void loadHistory(content.id);
    },

    clearPane(index) {
      const id = get().activeProject;
      if (id) setLayout(id, (l) => closePane(l, index));
    },

    async openTerminal(projectId) {
      const id = crypto.randomUUID();
      set((s) => ({
        terminalsByProject: {
          ...s.terminalsByProject,
          [projectId]: [...(s.terminalsByProject[projectId] ?? []), { id }],
        },
      }));
      await get().open({ kind: "terminal", id });
      await terminals.start(
        `terminal:${id}`,
        reported((c, r, ch) => api.ptyOpenShell({ projectId }, c, r, ch)),
      );
    },

    async closeTerminal(id) {
      clearEverywhere({ kind: "terminal", id });
      set((s) => ({
        terminalsByProject: Object.fromEntries(
          Object.entries(s.terminalsByProject).map(([p, list]) => [
            p,
            list.filter((t) => t.id !== id),
          ]),
        ),
      }));
      await terminals.kill(`terminal:${id}`);
    },

    async addCommand(projectId, command) {
      const saved = await attempt(() => api.commandsAdd(projectId, command));
      if (!saved) return false;
      set((s) => ({
        commands: { ...s.commands, [projectId]: [...(s.commands[projectId] ?? []), saved] },
      }));
      return true;
    },

    async removeCommand(id) {
      if ((await attempt(() => api.commandsRemove(id).then(() => true))) !== true) return;
      clearEverywhere({ kind: "command", id });
      set((s) => ({
        commands: Object.fromEntries(
          Object.entries(s.commands).map(([p, list]) => [p, list.filter((c) => c.id !== id)]),
        ),
      }));
      await terminals.kill(`command:${id}`);
    },

    async runCommand(id) {
      await get().open({ kind: "command", id });
      const key = `command:${id}`;
      if (!terminals.isRunning(key))
        await terminals.start(
          key,
          reported((c, r, ch) => api.commandsRun(id, c, r, ch)),
        );
    },

    async stopCommand(id) {
      await terminals.kill(`command:${id}`);
    },

    async openCli(sessionId) {
      const session = findSession(get(), sessionId);
      if (!session) return;
      const key = `cli:${sessionId}`;
      // A CLI view whose pane was closed is still running: just show it again.
      if (!terminals.isRunning(key)) {
        let opened = false;
        await terminals.start(
          key,
          reported((c, r, ch) =>
            api.sessionsOpenCli(sessionId, c, r, ch).then((id) => {
              opened = true;
              return id;
            }),
          ),
        );
        if (!opened) return;
        // The backend stored this divider; adding it here keeps one copy.
        if (sessionId in get().events)
          set((s) => ({
            events: {
              ...s.events,
              [sessionId]: [
                ...s.events[sessionId],
                { event: { type: "cli_view" }, at: Date.now() },
              ],
            },
          }));
      }
      // Switch the panes already showing the session; else show it in the focused pane.
      const content: PaneContent = { kind: "session", id: sessionId, view: "cli" };
      const layout = get().layouts[session.projectId] ?? EMPTY_LAYOUT;
      if (layout.panes.some((p) => sameThing(p, content))) setView(sessionId, "cli");
      else await get().open(content);
      await refreshSessions(session.projectId);
    },

    async closeCli(sessionId) {
      setView(sessionId, "chat");
      await terminals.kill(`cli:${sessionId}`);
      await attempt(() => api.sessionsCloseCli(sessionId));
      const session = findSession(get(), sessionId);
      if (session) await refreshSessions(session.projectId);
    },

    async send(target, text, attachments = []) {
      const id =
        "sessionId" in target
          ? target.sessionId
          : (await createFromDraft(target.draftProjectId, text))?.id;
      if (!id) return false;
      const sessionId = id;
      const channel = new Channel<AgentEvent>();
      channel.onmessage = (event) => onEvent(sessionId, event);
      const sent =
        (await attempt(() =>
          api.sessionsSend(sessionId, text, attachments, channel).then(() => true),
        )) ?? false;
      if (!sent) {
        // The backend may have marked the session running before the start failed.
        const session = findSession(get(), sessionId);
        if (session) await refreshSessions(session.projectId);
      }
      return sent;
    },

    async answer(sessionId, requestId, decision) {
      await attempt(() => api.sessionsAnswerPermission(sessionId, requestId, decision));
    },

    async stop(sessionId) {
      await attempt(() => api.sessionsStop(sessionId));
      const session = findSession(get(), sessionId);
      if (session) await refreshSessions(session.projectId);
    },

    async setOptions(sessionId, p) {
      const session = sessionId ? findSession(get(), sessionId) : undefined;
      if (!session) {
        set((s) => ({ draft: { ...s.draft, ...p } }));
        return;
      }
      const next = {
        model: session.model,
        effort: session.effort,
        permissionMode: session.permissionMode,
        ...p,
      };
      await attempt(() =>
        api.sessionsSetOptions(session.id, next.model, next.effort, next.permissionMode),
      );
      await refreshSessions(session.projectId);
    },

    async addProject() {
      const path = await attempt(() => api.projectsPickFolder());
      if (!path) return;
      const project = await attempt(() => api.projectsAdd(path));
      if (!project) return;
      set((s) => ({
        projects: [...s.projects, project],
        sessions: { ...s.sessions, [project.id]: [] },
        commands: { ...s.commands, [project.id]: [] },
      }));
      await get().open({ kind: "draft", projectId: project.id });
    },

    async removeProject(projectId) {
      if ((await attempt(() => api.projectsRemove(projectId).then(() => true))) !== true) return;
      set((s) => {
        const drop = <T>(r: Record<string, T>) =>
          Object.fromEntries(Object.entries(r).filter(([k]) => k !== projectId));
        const projects = s.projects.filter((p) => p.id !== projectId);
        return {
          projects,
          sessions: drop(s.sessions),
          commands: drop(s.commands),
          layouts: drop(s.layouts),
          sections: drop(s.sections),
          activeProject:
            s.activeProject === projectId ? (projects[0]?.id ?? null) : s.activeProject,
        };
      });
    },

    async chooseFolder(projectId) {
      if (!(await attempt(() => api.projectsSetPath(projectId)))) return;
      const projects = await attempt(() => api.projectsList());
      if (projects) set({ projects });
      void get().refreshCounts(projectId);
    },

    async refreshQueue() {
      const queue = await attempt(() => api.queueList());
      if (queue) set({ queue });
    },

    async queuePrompt(sessionId, text, window, runAfter) {
      const ok = await attempt(() =>
        api.queueAdd(sessionId, text, runAfter + RESET_MARGIN_MS, window),
      );
      await get().refreshQueue();
      return !!ok;
    },

    async cancelQueued(id) {
      await attempt(() => api.queueRemove(id));
      await get().refreshQueue();
    },

    async sendQueued(item, now = false) {
      const retry = get().queueRetry[item.id];
      if (!now && retry && Date.now() - retry.failedAt < RETRY_MS) return;
      // A click on "Send now" while the runner sends the same item would send it twice.
      if (sendingQueued.has(item.id)) return;
      sendingQueued.add(item.id);
      try {
        await sendQueuedOnce(item, retry, now);
      } finally {
        sendingQueued.delete(item.id);
      }
      await get().refreshQueue();
    },

    async continueHere(sessionId, accountId) {
      await summarized(sessionId, () => api.sessionsContinueHere(sessionId, accountId));
    },

    async handOff(sessionId, accountId, model) {
      const projectId = findSession(get(), sessionId)?.projectId;
      const next = await summarized(sessionId, () => api.sessionsHandOff(sessionId, accountId));
      // A model picked from another AI's rows goes on the new chat before its first turn.
      if (next && model !== undefined) await get().setOptions(next.id, { model });
      // The old chat now records where it went.
      if (projectId) await refreshSessions(projectId);
    },

    async startCompare(projectId, accountIds, text) {
      const title = (text.split("\n").find((l) => l.trim()) ?? "").trim().slice(0, 60);
      const made: Session[] = [];
      for (const id of accountIds) {
        const account = get().accounts.find((a) => a.id === id);
        if (!account) return false;
        const session = await attempt(() =>
          api.sessionsCreate({
            projectId,
            accountId: id,
            client: account.client,
            title,
            model: null,
            effort: null,
            permissionMode: null,
            // Two agents editing one folder would overwrite each other.
            useWorktree: canWorktree(get(), projectId),
          }),
        );
        if (!session) {
          // The first chat (and its worktree) exists: show it in the list.
          if (made.length > 0) await refreshSessions(projectId);
          return false;
        }
        made.push(session);
      }
      const [a, b] = made;
      set((s) => ({
        sessions: { ...s.sessions, [projectId]: [...(s.sessions[projectId] ?? []), a, b] },
        events: { ...s.events, [a.id]: [], [b.id]: [] },
        compare: { projectId, ids: [a.id, b.id] },
        activeProject: projectId,
        screen: "work",
      }));
      setLayout(projectId, () => ({
        kind: "two",
        panes: [
          { kind: "session", id: a.id, view: "chat" },
          { kind: "session", id: b.id, view: "chat" },
        ],
        focus: 0,
      }));
      await get().sendBoth(text);
      return true;
    },

    async sendBoth(text) {
      const ids = get().compare?.ids ?? [];
      await Promise.all(ids.map((id) => get().send({ sessionId: id }, text)));
    },

    async stopBoth() {
      const ids = get().compare?.ids ?? [];
      await Promise.all(ids.map((id) => get().stop(id)));
    },

    closeCompare() {
      set({ compare: null });
    },

    async addAccount(client, name, color, useDefaultLogin) {
      const account = await attempt(() => api.accountsAdd(client, name, color, useDefaultLogin));
      if (!account) return null;
      set((s) => ({
        accounts: [...s.accounts, account],
        status: { ...s.status, [account.id]: "unknown" },
        usage: { ...s.usage, [account.id]: null },
      }));
      return account;
    },

    async updateAccount(id, name, color, icon) {
      if (
        (await attempt(() => api.accountsUpdate(id, name, color, icon).then(() => true))) !== true
      )
        return;
      set((s) => ({
        accounts: s.accounts.map((a) => (a.id === id ? { ...a, name, color, icon } : a)),
      }));
    },

    async removeAccount(id) {
      if ((await attempt(() => api.accountsRemove(id).then(() => true))) !== true) return;
      set((s) => ({ accounts: s.accounts.filter((a) => a.id !== id) }));
    },

    async refreshAccount(id) {
      // Usage comes from Claude sessions only; other providers have none yet.
      const claude = get().accounts.find((a) => a.id === id)?.client === "claude";
      const [status, usage] = await Promise.all([
        // A provider whose CLI isn't installed has an unknown status, not an error at every launch.
        api.accountsStatus(id).catch((e: ApiError) => {
          if (e?.code !== "cli.missing") set({ error: e });
          return undefined;
        }),
        claude ? attempt(() => api.usageLatest(id)) : null,
      ]);
      set((s) => ({
        status: { ...s.status, [id]: status ?? "unknown" },
        usage: { ...s.usage, [id]: usage ?? null },
      }));
    },

    dismissError() {
      set({ error: null });
    },

    async refreshGit(target) {
      const key = targetKey(target);
      if (!(key in get().git)) set((s) => ({ git: { ...s.git, [key]: "loading" } }));
      try {
        const st = await api.gitStatus(target);
        const stale = statusErrors.delete(key);
        set((s) => {
          const gitOutput = { ...s.gitOutput };
          if (stale) delete gitOutput[key];
          return { git: { ...s.git, [key]: st }, gitOutput };
        });
        // A worktree's right-panel counts are its own vs base, read whenever its status is.
        if ("sessionId" in target && findSession(get(), target.sessionId)?.worktreePath) {
          const c = await api.gitWorktreeCounts(target.sessionId).catch(() => null);
          set((s) => ({ counts: { ...s.counts, [key]: c ?? null } }));
        }
      } catch (e) {
        statusErrors.add(key);
        // Unknown, not "not a repository": null would offer `git init` for a missing git.
        set((s) => {
          const git = { ...s.git };
          if (git[key] === "loading") delete git[key];
          return { git, gitOutput: { ...s.gitOutput, [key]: e as ApiError } };
        });
      }
    },

    async refreshCounts(projectId) {
      const ids = projectId ? [projectId] : get().projects.map((p) => p.id);
      await Promise.all(
        ids.map(async (id) => {
          // A sidebar number is not worth an error: unknown shows as nothing.
          const c = await api.gitCounts(id).catch(() => null);
          set((s) => ({ counts: { ...s.counts, [id]: c ?? null } }));
        }),
      );
    },

    commit(target, message) {
      return gitAction(target, () => api.gitCommit(target, message));
    },

    pull(target) {
      return gitAction(target, () => api.gitPull(target));
    },

    push(target) {
      return gitAction(target, () => api.gitPush(target));
    },

    async initGit(projectId) {
      await gitAction({ projectId }, () => api.gitInit(projectId));
    },

    async writeMessage(sessionId) {
      try {
        return await api.gitWriteMessage(sessionId);
      } catch (e) {
        // Stopped from Background tasks: nothing to report.
        if ((e as ApiError).code !== "task.stopped")
          set((s) => ({ gitOutput: { ...s.gitOutput, [`s:${sessionId}`]: e as ApiError } }));
        return null;
      }
    },

    async deleteWorktree(sessionId) {
      const session = findSession(get(), sessionId);
      // A handed-off chat shares the worktree: it goes for all of them.
      const sharers = (session ? (get().sessions[session.projectId] ?? []) : []).filter(
        (x) => x.id === sessionId || (!!x.worktreePath && x.worktreePath === session?.worktreePath),
      );
      const done = await attempt(() => api.sessionsDeleteWorktree(sessionId).then(() => true));
      if (!done || !session) return;
      // A team ends with its worktree.
      await Promise.all([refreshSessions(session.projectId), get().refreshTeams()]);
      await Promise.all(sharers.map((x) => get().refreshGit({ sessionId: x.id })));
    },

    toggleRightPanel() {
      const open = !get().rightPanel;
      localStorage.setItem(RIGHT_PANEL_KEY, String(open));
      set({ rightPanel: open });
    },

    openPanelItem(kind) {
      editTabs((p) => fill(p, newTab(kind)));
    },

    selectPanelTab(id) {
      editTabs((p) => ({ ...p, active: id }));
    },

    closePanelTab(id) {
      editTabs((p) => close(p, id));
      for (const key of panelShells.get(id) ?? []) void terminals.kill(key);
      panelShells.delete(id);
    },

    panelShortcut(kind) {
      const s = get();
      if (kind !== "sidechat" && s.rightPanel && activeTab(s).kind === kind)
        return s.toggleRightPanel();
      showKind(kind);
    },

    showPanelTab(projectId, tabId) {
      set({ activeProject: projectId, screen: "work" });
      editTabs((p) => ({ ...p, active: tabId }), projectId);
    },

    async killTerminal(key) {
      await terminals.kill(key);
    },

    async stopTask(id) {
      await attempt(() => api.tasksStop(id));
    },

    async dismissTask(id) {
      await attempt(() => api.tasksDismiss(id));
    },

    async sendSide(key, options, text, attachments = []) {
      const shown = shownSideChat(get(), key);
      if (shown) return get().send({ sessionId: shown.id }, text, attachments);
      const account = get().accounts.find((a) => a.id === options.accountId);
      // A draft or a terminal has no main chat: the side chat starts in the project's folder.
      const main = findSession(get(), key);
      const projectId = main?.projectId ?? key.slice(2);
      if (!account) return false;
      const session = await attempt(() =>
        api.sessionsCreate({
          projectId,
          accountId: account.id,
          client: account.client,
          title: (text.split("\n").find((l) => l.trim()) ?? "").trim().slice(0, 60),
          model: options.model,
          effort: options.effort,
          permissionMode: options.permissionMode,
          useWorktree: false,
          parentSessionId: main?.id ?? null,
        }),
      );
      if (!session) return false;
      set((s) => ({
        sessions: { ...s.sessions, [projectId]: [...(s.sessions[projectId] ?? []), session] },
        events: { ...s.events, [session.id]: [] },
        sideChats: { ...s.sideChats, [key]: session.id },
      }));
      return get().send({ sessionId: session.id }, text, attachments);
    },

    newSideChat(key) {
      set((s) => ({ sideChats: { ...s.sideChats, [key]: null } }));
    },

    sideContext(sessionId, accountId) {
      return attempt(() => api.sessionsSideContext(sessionId, accountId));
    },

    async updateSession(sessionId, patch) {
      const session = findSession(get(), sessionId);
      await attempt(() => api.sessionsUpdate(sessionId, patch));
      if (session) await refreshSessions(session.projectId);
    },

    async deleteSession(sessionId, removeWorktree) {
      const session = findSession(get(), sessionId);
      const ok = await attempt(async () => {
        await api.sessionsDelete(sessionId, removeWorktree);
        return true;
      });
      if (!session) return;
      // A pane that showed the chat goes empty rather than pointing at nothing.
      if (ok)
        setLayout(session.projectId, (l) => ({
          ...l,
          panes: l.panes.map((c) => (c?.kind === "session" && c.id === sessionId ? null : c)),
        }));
      await refreshSessions(session.projectId);
    },

    async forkSession(sessionId) {
      const source = findSession(get(), sessionId);
      const fork = await attempt(() => api.sessionsFork(sessionId));
      if (!fork) return;
      set((s) => ({
        sessions: {
          ...s.sessions,
          [fork.projectId]: [...(s.sessions[fork.projectId] ?? []), fork],
        },
      }));
      // Opening loads the copied transcript.
      await get().open({ kind: "session", id: fork.id, view: "chat" });
      // A Claude chat with a CLI conversation resumes it as a copy; any other
      // fork is briefed with a summary in its composer, like a side chat.
      if (source?.client === "claude" && source.cliSessionId) return;
      set({ continuing: fork.id });
      const text = await attempt(() => api.sessionsSideContext(fork.id, fork.accountId));
      set((s) => ({
        continuing: null,
        prefill: text ? { ...s.prefill, [fork.id]: text } : s.prefill,
      }));
    },

    async createSection(projectId, name) {
      const made = await attempt(() => api.sectionsCreate(projectId, name));
      await refreshSections(projectId);
      return made;
    },

    async renameSection(projectId, id, name) {
      await attempt(() => api.sectionsRename(id, name));
      await refreshSections(projectId);
    },

    async deleteSection(projectId, id) {
      await attempt(() => api.sectionsDelete(id));
      await Promise.all([refreshSections(projectId), refreshSessions(projectId)]);
    },

    async openAsChat(sessionId) {
      const side = findSession(get(), sessionId);
      if (!side || !(await attempt(() => api.sessionsOpenAsChat(sessionId).then(() => true))))
        return;
      // Its main chat shows the newest remaining side chat, or a blank one.
      const parent = side.parentSessionId;
      set((s) => {
        const sideChats = { ...s.sideChats };
        if (parent) delete sideChats[parent];
        return { sideChats };
      });
      await refreshSessions(side.projectId);
      const content: PaneContent = { kind: "session", id: sessionId, view: "chat" };
      if (get().activeProject !== side.projectId) return get().open(content);
      // No free pane: grow the layout by one (the focused pane holds the main chat,
      // which must stay on screen); a full grid falls back to the focused pane.
      const l = activeLayout(get());
      const bigger = NEXT_KIND[l.kind];
      if (!l.panes.includes(null) && bigger) get().setLayoutKind(bigger);
      const free = activeLayout(get()).panes.indexOf(null);
      if (free >= 0) get().placeInPane(free, content);
      else await get().open(content);
    },

    setBrowserPage(projectId, tabId, page) {
      editTabs((p) => update(p, tabId, page), projectId, false);
    },

    openPreview(target, path) {
      const key = targetKey(target);
      const open = tabsOf(get(), get().activeProject).tabs.find(
        (t) => t.kind === "preview" && t.path === path && targetKey(t.target) === key,
      );
      editTabs((p) =>
        open
          ? { ...p, active: open.id }
          : fill(p, { id: crypto.randomUUID(), kind: "preview", target, path }),
      );
    },

    async startPanelShell(target, tabId) {
      const key = `panel:${targetKey(target)}:${tabId}`;
      panelShells.set(tabId, (panelShells.get(tabId) ?? new Set()).add(key));
      await terminals.start(
        key,
        reported((c, r, ch) => api.ptyOpenShell(target, c, r, ch)),
      );
    },

    showChanges() {
      showKind("changes");
    },

    setScreen(screen) {
      set({ screen });
      // Picking a screen leaves the Settings page.
      useSettings.getState().close();
    },

    async openReview(target, path) {
      set({
        screen: "review",
        review: { target, path: path ?? null, diff: null, conflict: null },
      });
      if (path) return get().selectReviewFile(path);
      await get().refreshGit(target);
      const st = get().git[targetKey(target)];
      // Mid-merge, the conflicted files are what needs looking at first.
      const files = st && st !== "loading" ? st.files : [];
      const first = (files.find((f) => f.code === "U") ?? files[0])?.path;
      if (first) await get().selectReviewFile(first);
    },

    async selectReviewFile(path) {
      const review = get().review;
      if (!review) return;
      set({ review: { ...review, path, diff: null, conflict: null } });
      const st = get().git[targetKey(review.target)];
      const conflicted =
        st && st !== "loading" && st.files.some((f) => f.path === path && f.code === "U");
      if (conflicted) {
        const conflict = await attempt(() => api.conflictFile(review.target, path));
        if (conflict && get().review?.path === path)
          set((s) => ({ review: s.review && { ...s.review, conflict } }));
        return;
      }
      const diff = await attempt(() => api.reviewDiff(review.target, path));
      // Another file may have been picked meanwhile.
      if (diff && get().review?.path === path)
        set((s) => ({ review: s.review && { ...s.review, diff } }));
    },

    closeReview() {
      set({ screen: "work", review: null });
    },

    async reviewChunk(patch, action) {
      const review = get().review;
      if (!review?.path) return;
      await gitAction(review.target, () => api.reviewApply(review.target, patch, action));
      await get().selectReviewFile(review.path);
    },

    async reviewWholeFile(undo) {
      const review = get().review;
      if (!review?.path) return;
      await gitAction(review.target, () => api.reviewFile(review.target, review.path!, undo));
      await get().selectReviewFile(review.path);
    },

    addComment(c) {
      const key = get().review && targetKey(get().review!.target);
      if (!key) return;
      set((s) => ({
        reviewComments: { ...s.reviewComments, [key]: [...(s.reviewComments[key] ?? []), c] },
      }));
    },

    removeComment(index) {
      const key = get().review && targetKey(get().review!.target);
      if (!key) return;
      set((s) => ({
        reviewComments: {
          ...s.reviewComments,
          [key]: (s.reviewComments[key] ?? []).filter((_, i) => i !== index),
        },
      }));
    },

    discardComments() {
      const key = get().review && targetKey(get().review!.target);
      if (key) set((s) => ({ reviewComments: { ...s.reviewComments, [key]: [] } }));
    },

    async sendComments() {
      const target = get().review?.target;
      if (!target || !("sessionId" in target)) return;
      const comments = get().reviewComments[targetKey(target)] ?? [];
      if (comments.length === 0) return;
      if (await get().send({ sessionId: target.sessionId }, commentsPrompt(comments, i18n.t)))
        get().discardComments();
    },

    async mergeWorktree(sessionId) {
      const session = findSession(get(), sessionId);
      if (!session) return;
      const target = { projectId: session.projectId };
      await landOnce(sessionId, "merge", async () => {
        let conflicts = false;
        const ok = await gitAction({ sessionId }, async () => {
          conflicts = await api.gitMergeWorktree(sessionId);
        });
        if (!ok) return;
        await get().refreshGit(target);
        if (conflicts) await get().openReview(target);
      });
    },

    async openPr(sessionId) {
      await landOnce(sessionId, "pr", async () => {
        let url = "";
        const ok = await gitAction({ sessionId }, async () => {
          url = await api.gitOpenPr(sessionId);
        });
        if (ok) set((s) => ({ prUrls: { ...s.prUrls, [sessionId]: url } }));
        if (ok && url) void attempt(() => api.openLink(url));
      });
    },

    async pullMerge(target) {
      let conflicts = false;
      const ok = await gitAction(target, async () => {
        conflicts = await api.gitPullMerge(target);
      });
      if (ok && conflicts) await get().openReview(target);
    },

    async resolveConflict(index, side) {
      const review = get().review;
      if (!review?.path) return;
      const path = review.path;
      const conflicts = review.conflict?.segments.filter((x) => x.kind === "conflict") ?? [];
      const shown = index === null ? undefined : conflicts[index];
      const seen: [string[], string[]] | null =
        shown?.kind === "conflict" ? [shown.ours, shown.theirs] : null;
      await gitAction(review.target, () =>
        api.conflictResolve(review.target, path, index, seen, side),
      );
      await get().selectReviewFile(path);
    },

    async restartConflicts() {
      const review = get().review;
      if (!review?.path) return;
      const path = review.path;
      await gitAction(review.target, () => api.conflictRestart(review.target, path));
      await get().selectReviewFile(path);
    },

    async markResolved() {
      const review = get().review;
      if (!review?.path) return;
      const path = review.path;
      await gitAction(review.target, () => api.conflictMarkResolved(review.target, path));
      await get().selectReviewFile(path);
    },

    async endMerge(target, abort) {
      if ((await gitAction(target, () => api.gitMergeEnd(target, abort))) && get().review)
        get().closeReview();
    },
  };
});

/** Whether `b` differs from `a` only by its last streamed text piece growing. */
function onlyTextGrew(a: TimedEvent[] | undefined, b: TimedEvent[] | undefined): boolean {
  if (!a || !b || a.length !== b.length || a.length === 0) return false;
  const n = a.length;
  // The store joins pieces in place, so every earlier entry is the same object.
  return (
    a[n - 1].event.type === "text_delta" &&
    b[n - 1].event.type === "text_delta" &&
    (n < 2 || a[n - 2] === b[n - 2])
  );
}

/**
 * The whole app state, like `useApp()`, but a reply streaming in a session
 * not in `watch` does not redraw the caller. For views that read many fields
 * but only the events of the sessions they show; a reply streams many
 * changes a second, and a plain `useApp()` redraws on every one.
 */
export function useAppQuiet(watch: readonly string[]): ReturnType<typeof useApp.getState> {
  const kept = useRef<ReturnType<typeof useApp.getState> | null>(null);
  return useApp((s) => {
    const prev = kept.current;
    if (prev && quietChange(prev, s, watch)) return prev;
    kept.current = s;
    return s;
  });
}

/** Whether `next` differs from `prev` only by text streaming in unwatched sessions. */
function quietChange(prev: State, next: State, watch: readonly string[]): boolean {
  for (const key of Object.keys(next) as (keyof State)[]) {
    if (key !== "events" && !Object.is(prev[key], next[key])) return false;
  }
  if (prev.events === next.events) return true;
  const ids = new Set([...Object.keys(prev.events), ...Object.keys(next.events)]);
  for (const id of ids) {
    const a = prev.events[id];
    const b = next.events[id];
    if (a === b) continue;
    if (watch.includes(id) || !onlyTextGrew(a, b)) return false;
  }
  return true;
}
