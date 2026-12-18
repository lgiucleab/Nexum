/**
 * The phone app: pairing help when there is no key, the desktop's sessions
 * (waiting ones first, grouped by project), and one session's live chat with
 * its permission cards and a composer. Everything goes through a `Connector`,
 * so tests drive it with a fake desktop.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ClientBadge } from "../components/ClientBadge";
import { ArrowUpIcon, ChevronIcon } from "../components/icons";
import { ChatTranscript } from "../features/chat/ChatTranscript";
import { buildTranscript, type TimedEvent } from "../features/chat/transcript";
import type { PermissionDecision } from "../lib/api";
import { cn } from "../lib/cn";
import type { Connector, DeskMsg, Link, LinkState, SessionRow } from "./link";

/** How long an error toast stays. */
const TOAST_MS = 5000;

/** "now", "5m", "3h", "2d" since `at`. */
function ago(at: number, now: number, t: TFunction): string {
  const m = Math.floor((now - at) / 60_000);
  if (m < 1) return t("mobile.now");
  if (m < 60) return t("mobile.minutes", { n: m });
  if (m < 60 * 24) return t("mobile.hours", { n: Math.floor(m / 60) });
  return t("mobile.days", { n: Math.floor(m / 1440) });
}

/** The app; `connect` is null when the phone has no pairing key. */
export function App({ connect }: { connect: Connector | null }) {
  const { t } = useTranslation();
  const [state, setState] = useState<LinkState>(connect ? "connecting" : "unpaired");
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  // Events of the open session; null until its history arrives.
  const [events, setEvents] = useState<TimedEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const link = useRef<Link | null>(null);
  const openRef = useRef<string | null>(null);

  useEffect(() => {
    if (!connect) return;
    const onMessage = (m: DeskMsg) => {
      if (m.type === "sessions") setSessions(m.sessions);
      else if (m.type === "history" && m.id === openRef.current)
        setEvents(m.events.map((event) => ({ event, at: 0 })));
      else if (m.type === "event" && m.id === openRef.current)
        // Before the history arrives, the history will hold this event.
        setEvents((es) => (es ? [...es, { event: m.event, at: Date.now() }] : es));
      else if (m.type === "error") setError(m.code);
    };
    const l = connect({
      onMessage,
      onState: (s) => {
        setState(s);
        if (s === "online") {
          l.send({ type: "sessions" });
          // Reconnected inside a chat: reload it, events may have been missed.
          if (openRef.current) l.send({ type: "history", id: openRef.current });
        }
      },
    });
    link.current = l;
    return () => l.close();
  }, [connect]);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [error]);

  /** Opens session `id` (or the list, for null). */
  const show = (id: string | null) => {
    openRef.current = id;
    setOpenId(id);
    setEvents(null);
    if (id) link.current?.send({ type: "history", id });
  };

  if (state === "unpaired")
    return (
      <main className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <h1 className="text-[18px] font-semibold">{t("mobile.pairTitle")}</h1>
        <p className="text-muted">{t("mobile.pairBody")}</p>
      </main>
    );

  const session = sessions.find((s) => s.id === openId);
  const toast = error && (
    <div
      role="alert"
      className="fixed inset-x-3 bottom-24 rounded-xl border border-warn-line bg-warn-bg px-3 py-2 text-warn-text"
    >
      {t(`errors.${error}`, { defaultValue: t("mobile.failed") })}
    </div>
  );

  if (openId)
    return (
      <main className="flex h-full flex-col">
        <header className="flex items-center gap-2.5 border-b border-border px-3.5 pt-3 pb-2.5">
          <button
            type="button"
            aria-label={t("mobile.back")}
            onClick={() => show(null)}
            className="grid h-8 w-6 place-items-center text-primary"
          >
            <ChevronIcon className="rotate-180" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[16px] font-semibold">{session?.title}</div>
            <div className="truncate text-[12.5px] text-faint">
              {session && `${session.project} · ${t(`clients.${session.client}`)}`}
            </div>
          </div>
          <StatePill state={state} />
        </header>
        {events ? (
          <ChatTranscript
            items={buildTranscript(events)}
            client={session?.client ?? "claude"}
            onAnswer={(requestId: string, decision: PermissionDecision) =>
              link.current?.send({ type: "answer", id: openId, requestId, decision })
            }
          />
        ) : (
          <p className="flex-1 p-6 text-center text-faint">{t("mobile.loading")}</p>
        )}
        <Composer
          disabled={state !== "online"}
          placeholder={t("mobile.message", {
            client: t(`clients.${session?.client ?? "claude"}`),
          })}
          onSend={(text) => link.current?.send({ type: "send", id: openId, text })}
        />
        {toast}
      </main>
    );

  return (
    <main className="flex h-full flex-col">
      <header className="flex items-center gap-2.5 border-b border-border px-[18px] pt-4 pb-2.5">
        <div
          aria-hidden
          className="grid h-[26px] w-[26px] flex-none place-items-center border-[1.5px] border-foreground text-[14px] font-semibold"
        >
          {t("mobile.title").slice(0, 1)}
        </div>
        <div className="flex-1">
          <div className="text-[16px] font-semibold">{t("mobile.title")}</div>
          <div className="text-[12.5px] text-faint">{t("mobile.computer")}</div>
        </div>
        <StatePill state={state} />
      </header>
      <SessionList sessions={sessions} onOpen={show} />
      {toast}
    </main>
  );
}

/** "Connected" / "Computer offline" / "Connecting…". */
function StatePill({ state }: { state: LinkState }) {
  const { t } = useTranslation();
  const on = state === "online";
  return (
    <span className="flex items-center gap-1.5 text-[12px] text-faint">
      <span className={cn("h-[7px] w-[7px] rounded-full", on ? "bg-green" : "bg-input")} />
      {t(on ? "mobile.online" : state === "offline" ? "mobile.offline" : "mobile.connecting")}
    </span>
  );
}

/** Sessions by project, waiting ones first, then the most recent. */
function SessionList({
  sessions,
  onOpen,
}: {
  sessions: SessionRow[];
  onOpen: (id: string) => void;
}) {
  const { t } = useTranslation();
  // Read once per mount: the list re-renders on every update from the desktop anyway.
  const [now] = useState(Date.now);
  const groups = useMemo(() => {
    const sorted = [...sessions].sort(
      (a, b) => Number(b.state === "waiting") - Number(a.state === "waiting") || b.at - a.at,
    );
    const by = new Map<string, SessionRow[]>();
    for (const s of sorted) by.set(s.project, [...(by.get(s.project) ?? []), s]);
    return [...by];
  }, [sessions]);
  if (sessions.length === 0)
    return <p className="p-6 text-center text-faint">{t("mobile.noSessions")}</p>;
  return (
    <div className="flex-1 overflow-y-auto py-1.5">
      {groups.map(([project, rows]) => (
        <section key={project}>
          <h2 className="px-4 pt-3 pb-1 text-[12px] tracking-wide text-faint uppercase">
            {project}
          </h2>
          {rows.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onOpen(s.id)}
              className="flex w-full items-center gap-2.5 border-b border-border px-4 py-2.5 text-left active:bg-default"
            >
              {/* The logo inside a ring in the account's color, as in the desktop sidebar. */}
              <span
                className="grid h-[30px] w-[30px] flex-none place-items-center rounded-full bg-default"
                style={{ boxShadow: `0 0 0 1.5px ${s.color}` }}
              >
                <ClientBadge client={s.client} size={16} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex justify-between gap-2 text-[15px]">
                  <span className="truncate">{s.title}</span>
                  <span className="flex-none text-[12.5px] text-faint">{ago(s.at, now, t)}</span>
                </span>
                <span
                  className={cn(
                    "block truncate text-[13.5px]",
                    s.state === "waiting"
                      ? "text-attention-text"
                      : s.state === "working"
                        ? "text-green"
                        : "text-muted",
                  )}
                >
                  {s.state === "waiting"
                    ? t("mobile.waiting")
                    : s.state === "working"
                      ? t("mobile.working")
                      : s.line}
                </span>
              </span>
            </button>
          ))}
        </section>
      ))}
    </div>
  );
}

/** A one-line growing text box and a send button. */
function Composer(p: { disabled: boolean; placeholder: string; onSend: (text: string) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const send = () => {
    const v = text.trim();
    if (!v || p.disabled) return;
    p.onSend(v);
    setText("");
  };
  return (
    <div className="flex items-end gap-2 border-t border-border px-3 pt-2.5 pb-[max(env(safe-area-inset-bottom),14px)]">
      <textarea
        rows={1}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={p.placeholder}
        aria-label={p.placeholder}
        className="max-h-32 min-h-[38px] flex-1 resize-none rounded-[19px] border border-input bg-transparent px-3.5 py-2 text-[16px] outline-none placeholder:text-faint focus:border-attention"
      />
      <button
        type="button"
        aria-label={t("mobile.send")}
        disabled={p.disabled || !text.trim()}
        onClick={send}
        className="grid h-[38px] w-[38px] flex-none place-items-center rounded-full bg-primary text-primary-foreground disabled:opacity-40"
      >
        <ArrowUpIcon />
      </button>
    </div>
  );
}
