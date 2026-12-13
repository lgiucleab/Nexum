/**
 * The right panel's Background tasks tab: every project's work that runs or
 * waits in no visible pane (see `rows.ts`), grouped by project, each row with
 * its state and the one or two actions that matter. Also the badge the tab
 * and its menu item show: how many rows run or need you, clay when any needs you.
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { cn } from "../../lib/cn";
import { useApp } from "../../stores/app";
import { sendTime } from "../chat/format";
import { formatAge, useNow } from "../sidebar/settled";
import { backgroundTasks, badge, type Row, type RowAction, type RowState } from "./rows";

/** The dot's and the state's colour: clay only for Running and Needs you. */
const TONE: Record<RowState, { dot: string; text: string }> = {
  running: { dot: "bg-attention", text: "text-attention-text" },
  needs: { dot: "bg-attention", text: "text-attention-text" },
  done: { dot: "bg-green", text: "text-green" },
  failed: { dot: "bg-red", text: "text-red" },
  queued: { dot: "bg-faint", text: "text-faint" },
  stopped: { dot: "bg-faint", text: "text-faint" },
};

/** The count of rows that run or need you, as a small pill; nothing at zero. */
export function TasksBadge() {
  const { t } = useTranslation();
  const { count, needs } = useApp(useShallow(badge));
  if (count === 0) return null;
  return (
    <span
      role="img"
      aria-label={t("tasks.badge", { count })}
      data-needs={needs || undefined}
      className={cn(
        "grid h-4 min-w-4 flex-none place-items-center rounded-full px-1 text-[10.5px] font-semibold",
        needs ? "bg-attention text-background" : "bg-muted text-muted-foreground",
      )}
    >
      {count}
    </span>
  );
}

/** The tab: the groups, or one line when nothing runs in the background. */
export function TasksTab() {
  const { t } = useTranslation();
  // The whole state: the rows read most of it, and new row objects would defeat a shallow compare.
  const state = useApp();
  const groups = useMemo(() => backgroundTasks(state), [state]);
  const { projects, activeProject: active } = state;
  if (groups.length === 0)
    return <p className="px-3 py-4 text-[12.5px] text-muted-foreground">{t("tasks.empty")}</p>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-2">
      {groups.map((g) => {
        const name = g.projectId
          ? (projects.find((p) => p.id === g.projectId)?.name ?? "")
          : t("tasks.accounts");
        const hint = g.projectId
          ? g.projectId === active
            ? t("tasks.activeProject")
            : ""
          : t("tasks.accountsHint");
        return (
          <section key={g.projectId ?? "accounts"} aria-label={name}>
            <div className="flex justify-between px-3 pt-2.5 pb-1 text-[11px] text-faint">
              <span className="truncate">{name}</span>
              <span>{hint}</span>
            </div>
            <ul>
              {g.rows.map((r) => (
                <TaskRow key={r.key} row={r} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** A row's title: the user's own text when it has one, else what the tab calls it. */
function useTitle(row: Row): string {
  const { t } = useTranslation();
  switch (row.kind) {
    case "queued":
      return t("tasks.quoted", { text: row.title });
    case "agent":
    case "handOver":
      return `${row.team} · ${t(`teams.roles.${row.role}`)}`;
    case "shell":
    case "panelShell":
      return t("tasks.shell");
    case "oneShot":
      return t(`tasks.oneShot.${row.task!.kind}`);
    case "limits":
      return t("tasks.limitsTitle");
    default:
      return row.title;
  }
}

/** A row's meta line: what it is, then its details (account, device, error) and its time. */
function useMeta(row: Row): string {
  const { t, i18n } = useTranslation();
  const now = useNow();
  const account = useApp((s) => s.accounts.find((a) => a.id === row.accountId)?.name);
  const chat = useApp((s) =>
    row.kind === "oneShot" && row.sessionId
      ? Object.values(s.sessions)
          .flat()
          .find((x) => x.id === row.sessionId)?.title
      : undefined,
  );
  const pct = useApp((s) =>
    row.accountId ? s.usage[row.accountId]?.usage.five_hour_pct : undefined,
  );
  const age = (at: number) => {
    const a = formatAge(Math.max(0, now - at));
    return t(`sidebar.age.${a.unit}`, { n: a.n });
  };
  const at = row.at ?? null;
  const parts: (string | null | undefined)[] = [];
  switch (row.kind) {
    case "queued":
      parts.push(
        t("tasks.kind.queued"),
        row.fromDevice ? t("tasks.fromDevice") : null,
        row.state === "failed"
          ? t("tasks.sendFailed")
          : at !== null
            ? t("tasks.sendsAt", { time: sendTime(at, i18n.language) })
            : null,
      );
      break;
    case "handOver":
      parts.push(
        t("tasks.kind.handOver"),
        t("tasks.handOverTo", { role: t(`teams.roles.${row.to}`) }),
      );
      break;
    case "limits": {
      const note = row.task?.note;
      parts.push(
        account,
        note === "read" && pct != null ? t("tasks.fiveHour", { pct: Math.round(pct) }) : null,
      );
      if (row.state !== "running" && at !== null) parts.push(age(at));
      break;
    }
    case "oneShot":
      parts.push(
        chat,
        row.state === "failed" && row.task?.note ? t(`errors.${row.task.note}`) : null,
        at !== null ? age(at) : null,
      );
      break;
    default:
      parts.push(
        t(`tasks.kind.${row.kind}`),
        account,
        row.state === "needs" ? t("tasks.waiting") : null,
        at !== null && row.state === "running" ? age(at) : null,
      );
  }
  return parts.filter(Boolean).join(" · ");
}

/** What each action does, from the store's existing actions. */
function run(row: Row, action: RowAction) {
  const s = useApp.getState();
  const id = row.termKey?.split(":")[1] ?? "";
  switch (action) {
    case "open":
      if (row.kind === "command") return s.open({ kind: "command", id });
      if (row.kind === "shell") return s.open({ kind: "terminal", id });
      if (row.kind === "panelShell")
        // A chat's Terminal tab follows the chat: show the chat first, then the tab.
        return (
          row.sessionId
            ? s.open({ kind: "session", id: row.sessionId, view: "chat" })
            : Promise.resolve()
        ).then(() => s.showPanelTab(row.projectId!, row.tabId!));
      return s.open({ kind: "session", id: row.sessionId!, view: "chat" });
    case "stop":
      if (row.kind === "oneShot") return s.stopTask(row.task!.id);
      if (row.kind === "cliView") return s.closeCli(row.sessionId!);
      if (row.termKey) return s.killTerminal(row.termKey);
      // A chat's or a team agent's: only that chat stops.
      return s.stop(row.sessionId!);
    case "sendNow":
    case "retry":
      return s.sendQueued(row.item!, true);
    case "cancel":
      return s.cancelQueued(row.item!.id);
    case "dismiss":
      return s.dismissTask(row.task!.id);
  }
}

/** One row: dot, title and state on top; the meta line and the actions below. */
function TaskRow({ row }: { row: Row }) {
  const { t } = useTranslation();
  const title = useTitle(row);
  const meta = useMeta(row);
  // The limits row is quiet: never clay, and its outcome stands in for its state.
  const quiet = row.kind === "limits";
  const tone = quiet ? TONE.stopped : TONE[row.state];
  const state =
    quiet && row.state !== "running"
      ? t(`tasks.limits.${row.task?.note ?? "read"}`)
      : t(`tasks.state.${row.state}`);
  return (
    <li
      aria-label={title}
      className="mx-1.5 grid grid-cols-[10px_1fr_auto] gap-x-2 rounded-lg px-1.5 py-2 hover:bg-muted/60"
    >
      <span aria-hidden className={cn("mt-1.5 h-[7px] w-[7px] rounded-full", tone.dot)} />
      <span
        className={cn("truncate text-[12.5px]", quiet && "text-muted-foreground")}
        title={title}
      >
        {title}
      </span>
      <span className={cn("text-[11.5px] whitespace-nowrap", tone.text)}>{state}</span>
      <span className="col-start-2 truncate text-[11.5px] text-faint" title={meta}>
        {meta}
      </span>
      <span className="col-start-3 flex justify-end gap-1">
        {row.actions.map((a) => (
          <Button
            key={a}
            type="button"
            variant="outline"
            size="xs"
            className="h-5 px-2 text-[11.5px] font-normal"
            onClick={() => void run(row, a)}
          >
            {t(`tasks.actions.${a}`)}
          </Button>
        ))}
      </span>
    </li>
  );
}
