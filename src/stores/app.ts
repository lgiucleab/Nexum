/**
 * The app's state: accounts, projects, sessions and every session's events,
 * plus the actions the window calls. Components read this store and call its
 * actions; only this file talks to the backend API.
 */
import { Channel } from "@tauri-apps/api/core";
import { create } from "zustand";
import * as api from "../lib/api";
import type {
  Account,
  AccountStatus,
  AgentEvent,
  ApiError,
  PermissionDecision,
  Project,
  Session,
  UsageSnapshot,
} from "../lib/api";
import { fromStored, type TimedEvent } from "../features/chat/transcript";

/** What the main area shows: a session, or a new-session draft in a project. */
export type Selection =
  { kind: "session"; id: string } | { kind: "draft"; projectId: string } | null;

/** Options for the session the next message creates. */
export type Draft = {
  accountId: string | null;
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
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
  /** Events by session id; a key exists once the session's history is loaded. */
  events: Record<string, TimedEvent[]>;
  selected: Selection;
  draft: Draft;
  /** The last failed action, shown in the error bar until dismissed. */
  error: ApiError | null;
};

/** What the window can do. */
export type Actions = {
  load(): Promise<void>;
  select(sel: Selection): Promise<void>;
  /** Sends to the selected session (creating it from the draft first). False when it failed. */
  send(text: string): Promise<boolean>;
  answer(requestId: string, decision: PermissionDecision): Promise<void>;
  stop(): Promise<void>;
  setOptions(p: Partial<Draft>): Promise<void>;
  addProject(): Promise<void>;
  /** Adds a Claude account; null when it failed. */
  addAccount(name: string, color: string, useDefaultLogin: boolean): Promise<Account | null>;
  updateAccount(id: string, name: string, color: string): Promise<void>;
  removeAccount(id: string): Promise<void>;
  refreshAccount(id: string): Promise<void>;
  dismissError(): void;
};

/** The state before `load`, also used by tests to reset the store. */
export const initialState: State = {
  ready: "loading",
  accounts: [],
  status: {},
  usage: {},
  projects: [],
  sessions: {},
  events: {},
  selected: null,
  draft: { accountId: null, model: null, effort: null, permissionMode: null },
  error: null,
};

/** A session found in any project. */
export function findSession(state: State, id: string): Session | undefined {
  for (const list of Object.values(state.sessions)) {
    const s = list.find((x) => x.id === id);
    if (s) return s;
  }
}

/** The app store. */
export const useApp = create<State & Actions>()((set, get) => {
  /** Sessions whose history is being fetched, so a second select does not load it twice. */
  const loading = new Set<string>();

  /** Runs an action; a rejection lands in the error bar instead of throwing. */
  async function attempt<T>(run: () => Promise<T>): Promise<T | undefined> {
    try {
      return await run();
    } catch (e) {
      set({ error: e as ApiError });
      return undefined;
    }
  }

  /** Re-reads a project's sessions (status, cli id, options). */
  async function refreshSessions(projectId: string) {
    const list = await attempt(() => api.sessionsList(projectId));
    if (list) set((s) => ({ sessions: { ...s.sessions, [projectId]: list } }));
  }

  /** Stores one live event for its own session, whichever session is on screen. */
  function onEvent(sessionId: string, event: AgentEvent) {
    set((s) => ({
      events: {
        ...s.events,
        [sessionId]: [...(s.events[sessionId] ?? []), { event, at: Date.now() }],
      },
    }));
    // These change what the backend knows about the session or the account.
    if (event.type === "user_message" || event.type === "turn_end" || event.type === "exited") {
      const session = findSession(get(), sessionId);
      if (!session) return;
      void refreshSessions(session.projectId);
      if (event.type !== "user_message") void get().refreshAccount(session.accountId);
    }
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
      }),
    );
    if (!session) return undefined;
    set((s) => ({
      sessions: { ...s.sessions, [projectId]: [...(s.sessions[projectId] ?? []), session] },
      events: { ...s.events, [session.id]: [] },
      selected: { kind: "session", id: session.id },
    }));
    return session;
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
      const [accounts, projects] = loaded;
      const lists = await Promise.all(projects.map((p) => attempt(() => api.sessionsList(p.id))));
      set({
        ready: "ok",
        accounts,
        projects,
        sessions: Object.fromEntries(projects.map((p, i) => [p.id, lists[i] ?? []])),
        status: Object.fromEntries(accounts.map((a) => [a.id, "unknown" as const])),
      });
      await Promise.all(accounts.map((a) => get().refreshAccount(a.id)));
    },

    async select(sel) {
      set({ selected: sel });
      if (sel?.kind !== "session" || sel.id in get().events || loading.has(sel.id)) return;
      loading.add(sel.id);
      const history = await attempt(() => api.sessionsMessages(sel.id)).finally(() =>
        loading.delete(sel.id),
      );
      if (!history) return;
      // Keep any live event that arrived while the history was loading.
      set((s) => ({
        events: { ...s.events, [sel.id]: [...fromStored(history), ...(s.events[sel.id] ?? [])] },
      }));
    },

    async send(text) {
      const sel = get().selected;
      let id: string | undefined;
      if (sel?.kind === "draft") id = (await createFromDraft(sel.projectId, text))?.id;
      else if (sel?.kind === "session") id = sel.id;
      if (!id) return false;
      const sessionId = id;
      const channel = new Channel<AgentEvent>();
      channel.onmessage = (event) => onEvent(sessionId, event);
      const sent =
        (await attempt(() => api.sessionsSend(sessionId, text, channel).then(() => true))) ?? false;
      if (!sent) {
        // The backend may have marked the session running before the start failed.
        const session = findSession(get(), sessionId);
        if (session) await refreshSessions(session.projectId);
      }
      return sent;
    },

    async answer(requestId, decision) {
      const sel = get().selected;
      if (sel?.kind === "session")
        await attempt(() => api.sessionsAnswerPermission(sel.id, requestId, decision));
    },

    async stop() {
      const sel = get().selected;
      if (sel?.kind !== "session") return;
      await attempt(() => api.sessionsStop(sel.id));
      const session = findSession(get(), sel.id);
      if (session) await refreshSessions(session.projectId);
    },

    async setOptions(p) {
      const sel = get().selected;
      if (sel?.kind !== "session") {
        set((s) => ({ draft: { ...s.draft, ...p } }));
        return;
      }
      const session = findSession(get(), sel.id);
      if (!session) return;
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
        selected: { kind: "draft", projectId: project.id },
      }));
    },

    async addAccount(name, color, useDefaultLogin) {
      const account = await attempt(() => api.accountsAdd("claude", name, color, useDefaultLogin));
      if (!account) return null;
      set((s) => ({
        accounts: [...s.accounts, account],
        status: { ...s.status, [account.id]: "unknown" },
        usage: { ...s.usage, [account.id]: null },
      }));
      return account;
    },

    async updateAccount(id, name, color) {
      if ((await attempt(() => api.accountsUpdate(id, name, color).then(() => true))) !== true)
        return;
      set((s) => ({ accounts: s.accounts.map((a) => (a.id === id ? { ...a, name, color } : a)) }));
    },

    async removeAccount(id) {
      if ((await attempt(() => api.accountsRemove(id).then(() => true))) !== true) return;
      set((s) => ({ accounts: s.accounts.filter((a) => a.id !== id) }));
    },

    async refreshAccount(id) {
      const [status, usage] = await Promise.all([
        attempt(() => api.accountsStatus(id)),
        attempt(() => api.usageLatest(id)),
      ]);
      set((s) => ({
        status: { ...s.status, [id]: status ?? "unknown" },
        usage: { ...s.usage, [id]: usage ?? null },
      }));
    },

    dismissError() {
      set({ error: null });
    },
  };
});
