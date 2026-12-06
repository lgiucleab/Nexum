/**
 * Test bench for the phase 1a backend: accounts (add, sign in, status),
 * projects, sessions, and a raw chat event log with stored history.
 * Throwaway UI until the real window (plan 1b); not the final design.
 */
import { Channel } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import * as api from "../../lib/api";
import type {
  Account,
  AgentEvent,
  ApiError,
  PermissionDecision,
  Project,
  Session,
} from "../../lib/api";

const input =
  "rounded-md border border-neutral-800 bg-neutral-900 px-2 py-1 text-sm outline-none focus:border-neutral-600";
const button = "rounded-md border border-neutral-700 px-2 py-1 text-sm disabled:opacity-40";

/** The bench. `onLogin` shows an account's sign-in in the terminal pane. */
export function EventLog({ onLogin }: { onLogin: (accountId: string) => void }) {
  const { t } = useTranslation();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountId, setAccountId] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState("");
  const [path, setPath] = useState("");
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);

  /** Shows a backend error in the user's language. */
  const fail = useCallback(
    (e: ApiError) => setError(t(`errors.${e.code}`, { defaultValue: e.message })),
    [t],
  );

  const loadAccounts = useCallback(() => api.accountsList().then(setAccounts).catch(fail), [fail]);
  const loadProjects = useCallback(() => api.projectsList().then(setProjects).catch(fail), [fail]);

  useEffect(() => {
    void loadAccounts();
    void loadProjects();
  }, [loadAccounts, loadProjects]);

  useEffect(() => {
    if (projectId) void api.sessionsList(projectId).then(setSessions).catch(fail);
  }, [projectId, fail]);

  useEffect(() => {
    if (sessionId)
      void api
        .sessionsMessages(sessionId)
        .then((history) => setEvents(history.map((m) => m.event)))
        .catch(fail);
  }, [sessionId, fail]);

  /** Adds a Claude account: the existing login, or a new empty one. */
  async function addAccount(useDefaultLogin: boolean) {
    const name = useDefaultLogin
      ? t("debug.bench.defaultName")
      : t("debug.bench.accountName", { n: accounts.length + 1 });
    await api.accountsAdd("claude", name, "#d97757", useDefaultLogin).catch(fail);
    await loadAccounts();
  }

  /** Asks the account's CLI whether it is signed in. */
  async function checkStatus() {
    setStatus(null);
    const s = await api.accountsStatus(accountId).catch(fail);
    if (s)
      setStatus(
        s.signedIn
          ? t("debug.bench.signedIn", { method: s.method ?? "" })
          : t("debug.bench.signedOut"),
      );
  }

  async function addProject() {
    const p = await api.projectsAdd(path).catch(fail);
    if (p) setProjectId(p.id);
    await loadProjects();
  }

  async function newSession() {
    const s = await api
      .sessionsCreate({
        projectId,
        accountId,
        client: "claude",
        title: t("debug.bench.untitled"),
        model: null,
        effort: null,
        permissionMode: null,
      })
      .catch(fail);
    if (!s) return;
    setSessions((prev) => [...prev, s]);
    setSessionId(s.id);
  }

  async function send() {
    if (!sessionId || !message.trim()) return;
    setError(null);
    const channel = new Channel<AgentEvent>();
    channel.onmessage = (e) => setEvents((prev) => [...prev, e]);
    const text = message;
    setMessage("");
    await api.sessionsSend(sessionId, text, channel).catch(fail);
  }

  async function answer(requestId: string, decision: PermissionDecision) {
    await api.sessionsAnswerPermission(sessionId, requestId, decision).catch(fail);
  }

  const answered = new Set(events.flatMap((e) => (e.type === "permission_answered" ? [e.id] : [])));

  return (
    <div className="flex h-full flex-col text-sm">
      <div className="flex flex-wrap items-center gap-2 border-b border-neutral-800 p-2">
        <select className={input} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
          <option value="">{t("debug.bench.pickAccount")}</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <button className={button} onClick={() => addAccount(true)}>
          {t("debug.bench.addDefault")}
        </button>
        <button className={button} onClick={() => addAccount(false)}>
          {t("debug.bench.addAccount")}
        </button>
        <button className={button} disabled={!accountId} onClick={() => onLogin(accountId)}>
          {t("debug.bench.signIn")}
        </button>
        <button className={button} disabled={!accountId} onClick={checkStatus}>
          {t("debug.bench.status")}
        </button>
        {status && <span className="text-neutral-400">{status}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-neutral-800 p-2">
        <input
          className={`${input} flex-1`}
          placeholder={t("debug.chat.projectPlaceholder")}
          value={path}
          onChange={(e) => setPath(e.target.value)}
        />
        <button className={button} disabled={!path.trim()} onClick={addProject}>
          {t("debug.bench.addProject")}
        </button>
        <select className={input} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">{t("debug.bench.pickProject")}</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select className={input} value={sessionId} onChange={(e) => setSessionId(e.target.value)}>
          <option value="">{t("debug.bench.pickSession")}</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {t("debug.bench.sessionLabel", {
                title: s.title,
                account: accounts.find((a) => a.id === s.accountId)?.name ?? "",
              })}
            </option>
          ))}
        </select>
        <button className={button} disabled={!projectId || !accountId} onClick={newSession}>
          {t("debug.bench.newSession")}
        </button>
      </div>
      {error && (
        <p className="border-b border-red-900 bg-red-950 px-3 py-2 text-red-300">{error}</p>
      )}
      <ol className="flex-1 space-y-1 overflow-y-auto p-3 font-mono text-xs">
        {events.map((e, i) => (
          <li key={i} className="rounded border border-neutral-900 bg-neutral-900/50 px-2 py-1">
            <span className="mr-2 rounded bg-neutral-800 px-1.5 py-0.5 text-neutral-300">
              {e.type}
            </span>
            <span className="break-all text-neutral-400">
              {JSON.stringify({ ...e, type: undefined })}
            </span>
            {e.type === "permission_request" && !answered.has(e.id) && (
              <span className="ml-2 inline-flex gap-1">
                <button
                  className="rounded bg-emerald-700 px-2 py-0.5 text-white"
                  onClick={() => answer(e.id, "allow")}
                >
                  {t("debug.chat.allow")}
                </button>
                <button
                  className="rounded bg-emerald-900 px-2 py-0.5 text-white"
                  onClick={() => answer(e.id, "always_allow")}
                >
                  {t("debug.bench.alwaysAllow")}
                </button>
                <button
                  className="rounded bg-red-800 px-2 py-0.5 text-white"
                  onClick={() => answer(e.id, "deny")}
                >
                  {t("debug.chat.deny")}
                </button>
              </span>
            )}
          </li>
        ))}
      </ol>
      <form
        className="flex gap-2 border-t border-neutral-800 p-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          className={`${input} flex-1`}
          placeholder={t("debug.chat.messagePlaceholder")}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          disabled={!sessionId}
        />
        <button type="submit" className={button} disabled={!sessionId || !message.trim()}>
          {t("debug.chat.send")}
        </button>
        <button
          type="button"
          className={button}
          disabled={!sessionId}
          onClick={() => api.sessionsStop(sessionId).catch(fail)}
        >
          {t("debug.bench.stop")}
        </button>
      </form>
    </div>
  );
}
