/**
 * One session in the sidebar: CLI badge, title, account dot, and a status
 * line (amber when the session is waiting for a permission answer), and a
 * clock badge with the earliest send time when a prompt is queued.
 */
import type { DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { ClientBadge } from "../../components/ClientBadge";
import { ClockIcon } from "../../components/icons";
import { Kbd } from "../../components/Kbd";
import type { Account, Session } from "../../lib/api";
import { cn } from "../../lib/cn";
import { modLabel } from "../../lib/platform";
import { clock } from "../chat/format";
import type { sessionLine } from "../chat/transcript";

/** Props: the session, its account, its status line and its ⌘n number (1–9) if any. */
type Props = {
  session: Session;
  account: Account | undefined;
  line: ReturnType<typeof sessionLine>;
  shortcut: number | null;
  active: boolean;
  onSelect: () => void;
  /** Starts dragging the session onto a pane. */
  onDragStart?: (e: DragEvent) => void;
  /** The earliest queued prompt's send time (Unix ms), if any. */
  queuedAt?: number | null;
};

/** A clickable session row. */
export function SessionRow({
  session,
  account,
  line,
  shortcut,
  active,
  onSelect,
  onDragStart,
  queuedAt,
}: Props) {
  const { t, i18n } = useTranslation();
  const color = account?.color ?? "#64646c";
  const branch = session.worktreePath && session.branch ? session.branch : null;
  return (
    <button
      type="button"
      onClick={onSelect}
      draggable={onDragStart !== undefined}
      onDragStart={onDragStart}
      className={cn(
        "mx-2 my-px flex w-[calc(100%-16px)] items-start gap-2.5 rounded-[7px] border border-transparent px-2 py-1.5 text-left",
        active ? "border-input bg-muted" : "hover:bg-muted/60",
      )}
    >
      <ClientBadge client={session.client} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="truncate">
            {session.title}
            <span
              className="ml-1.5 inline-block h-[7px] w-[7px] rounded-full align-[1px]"
              style={{ background: color }}
            />
          </span>
          {session.originDevice && (
            <span className="flex-none rounded-full border border-input px-1.5 text-[10.5px] whitespace-nowrap text-faint">
              {t("sidebar.fromOther")}
            </span>
          )}
          {queuedAt != null && (
            <span
              aria-label={t("queue.badge", { time: clock(queuedAt, i18n.language) })}
              className="flex flex-none items-center gap-1 font-mono text-[10.5px] text-primary"
            >
              <ClockIcon width={11} height={11} />
              {clock(queuedAt, i18n.language)}
            </span>
          )}
          {shortcut !== null && <Kbd>{modLabel + shortcut}</Kbd>}
        </span>
        {line?.kind === "needs" && (
          <span className="block pr-3 text-[11.5px] text-attention-text">
            {t("sidebar.wantsToUse", { tool: line.tool })}
          </span>
        )}
        {line?.kind === "text" && (
          <span className="block truncate pr-3 text-[11.5px] text-muted-foreground">
            {line.text}
          </span>
        )}
        {!line && branch && (
          <span className="block truncate font-mono text-[11px] text-muted-foreground">
            {branch}
          </span>
        )}
      </span>
    </button>
  );
}
