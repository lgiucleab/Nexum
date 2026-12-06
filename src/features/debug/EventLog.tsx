/**
 * Chat pane for spikes 1–3: starts a Claude Code session (default login) in a
 * folder, sends messages, and lists every normalized event as it arrives.
 * Permission requests get Allow / Deny buttons.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";

/** A normalized event from the backend (see `AgentEvent` in events.rs). */
type AgentEvent = { type: string; [key: string]: unknown };

/** Raw event log with a message box. */
export function EventLog() {
  const { t } = useTranslation();
  const [projectDir, setProjectDir] = useState("");
  const [chatId, setChatId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [answered, setAnswered] = useState<Set<string>>(new Set());

  /** Starts a session in `projectDir`; events stream into the list. */
  async function start() {
    setError(null);
    const channel = new Channel<AgentEvent>();
    channel.onmessage = (e) => setEvents((prev) => [...prev, e]);
    try {
      setChatId(await invoke<string>("chat_start", { projectDir, onEvent: channel }));
    } catch (e) {
      setError(String(e));
    }
  }

  /** Sends the message box contents. */
  async function send() {
    if (!chatId || !message.trim()) return;
    setEvents((prev) => [...prev, { type: "user_message", text: message }]);
    setMessage("");
    await invoke("chat_send", { id: chatId, text: message }).catch((e) => setError(String(e)));
  }

  /** Answers a permission request once. */
  async function answer(requestId: string, decision: "allow" | "deny") {
    setAnswered((prev) => new Set(prev).add(requestId));
    await invoke("chat_answer_permission", { id: chatId, requestId, decision }).catch((e) =>
      setError(String(e)),
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex gap-2 border-b border-neutral-800 p-3">
        <input
          className="flex-1 rounded-md border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm outline-none focus:border-neutral-600"
          placeholder={t("debug.chat.projectPlaceholder")}
          value={projectDir}
          onChange={(e) => setProjectDir(e.target.value)}
          disabled={chatId !== null}
        />
        <button
          className="rounded-md bg-neutral-100 px-3 py-1.5 text-sm font-medium text-neutral-900 disabled:opacity-40"
          onClick={start}
          disabled={chatId !== null || !projectDir.trim()}
        >
          {t("debug.chat.start")}
        </button>
      </div>
      {error && (
        <p className="border-b border-red-900 bg-red-950 px-3 py-2 text-sm text-red-300">{error}</p>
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
            {e.type === "permission_request" && !answered.has(String(e.id)) && (
              <span className="ml-2 inline-flex gap-1">
                <button
                  className="rounded bg-emerald-700 px-2 py-0.5 text-white"
                  onClick={() => answer(String(e.id), "allow")}
                >
                  {t("debug.chat.allow")}
                </button>
                <button
                  className="rounded bg-red-800 px-2 py-0.5 text-white"
                  onClick={() => answer(String(e.id), "deny")}
                >
                  {t("debug.chat.deny")}
                </button>
              </span>
            )}
          </li>
        ))}
      </ol>
      <form
        className="flex gap-2 border-t border-neutral-800 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          className="flex-1 rounded-md border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm outline-none focus:border-neutral-600"
          placeholder={t("debug.chat.messagePlaceholder")}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          disabled={chatId === null}
        />
        <button
          type="submit"
          className="rounded-md border border-neutral-700 px-3 py-1.5 text-sm disabled:opacity-40"
          disabled={chatId === null || !message.trim()}
        >
          {t("debug.chat.send")}
        </button>
      </form>
    </div>
  );
}
