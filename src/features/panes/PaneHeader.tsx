/**
 * A pane's header in the 2- and 4-pane layouts: the grip that drags the pane
 * elsewhere, a CLI badge or run dot, the title, and ✕ (empties the pane; a
 * terminal or command keeps running).
 */
import { useTranslation } from "react-i18next";
import { ClientBadge } from "../../components/ClientBadge";
import { GripIcon, XIcon } from "../../components/icons";
import type { Session } from "../../lib/api";
import { cn } from "../../lib/cn";
import { useApp } from "../../stores/app";
import type { PaneContent } from "../../stores/layout";
import { dragContent } from "./drag";
import { ViewSwitch } from "./ViewSwitch";

/** Props: the pane's index, content, and its session when it shows one. */
type Props = { index: number; content: NonNullable<PaneContent>; session?: Session };

/** The 30px header bar. */
export function PaneHeader({ index, content, session }: Props) {
  const { t } = useTranslation();
  const clearPane = useApp((s) => s.clearPane);
  const command = useApp((s) =>
    content.kind === "command"
      ? Object.values(s.commands)
          .flat()
          .find((c) => c.id === content.id)
      : undefined,
  );
  const running = useApp((s) =>
    content.kind === "terminal" || content.kind === "command"
      ? s.running[`${content.kind}:${content.id}`]
      : false,
  );
  const title =
    content.kind === "session"
      ? (session?.title ?? "")
      : content.kind === "draft"
        ? t("chat.newSession")
        : content.kind === "terminal"
          ? t("panes.terminal")
          : (command?.command ?? "");

  return (
    <header
      data-testid="pane-header"
      className="flex h-[30px] flex-none items-center gap-2 border-b border-border px-2.5 text-[13px] whitespace-nowrap text-muted"
    >
      <span
        draggable
        onDragStart={(e) => dragContent(e, content)}
        aria-label={t("panes.move")}
        title={t("panes.move")}
        className="cursor-grab text-faint active:cursor-grabbing"
      >
        <GripIcon width="12" height="12" />
      </span>
      {session ? (
        <ClientBadge client={session.client} size={16} />
      ) : content.kind !== "draft" ? (
        <span className={cn("h-[7px] w-[7px] rounded-full", running ? "bg-green" : "bg-input")} />
      ) : null}
      <span className="truncate">{title}</span>
      <span className="ml-auto" />
      {/* Every chat in the split has its own Chat / CLI switch; another device's chat is read-only. */}
      {session && content.kind === "session" && !session.originDevice && (
        <ViewSwitch session={session} view={content.view} mini />
      )}
      <button
        type="button"
        aria-label={t("panes.close")}
        onClick={() => clearPane(index)}
        className="text-faint hover:text-foreground"
      >
        <XIcon width="12" height="12" />
      </button>
    </header>
  );
}
