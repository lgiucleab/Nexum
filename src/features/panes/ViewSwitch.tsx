/**
 * The Chat / CLI switch: two icon buttons that show a session as Nexum's chat
 * or as the real CLI in a terminal (like Claude's chat / code switch). Used in
 * the window's top bar for the chat in focus and, smaller, in pane footers.
 */
import { MessageCircleIcon, SquareTerminalIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Tip } from "../../components/ui/tooltip";
import type { Session } from "../../lib/api";
import { cn } from "../../lib/cn";
import { useApp } from "../../stores/app";

/** Props: the session, the view it shows now, and whether to draw the small version. */
type Props = { session: Session; view: "chat" | "cli"; mini?: boolean };

/** Two buttons, the active one highlighted. Opening the CLI waits for a running turn. */
export function ViewSwitch({ session, view, mini = false }: Props) {
  const { t } = useTranslation();
  const openCli = useApp((s) => s.openCli);
  const closeCli = useApp((s) => s.closeCli);
  // Two CLIs on one conversation would fork it, so the chat's turn must end first.
  const blocked = view !== "cli" && session.status === "running";
  const item = (on: boolean) =>
    cn(
      "grid place-items-center rounded-[5px]",
      mini ? "h-5 w-6" : "h-[22px] w-7",
      on
        ? "bg-muted text-foreground"
        : "text-muted-foreground enabled:hover:text-foreground disabled:text-faint",
    );
  const cli = (
    <button
      type="button"
      disabled={blocked}
      aria-pressed={view === "cli"}
      onClick={() => view !== "cli" && void openCli(session.id)}
      aria-label={t("chat.cli")}
      className={item(view === "cli")}
    >
      <SquareTerminalIcon aria-hidden size={mini ? 12 : 14} />
    </button>
  );
  return (
    <div
      role="group"
      aria-label={t("panes.viewSwitch")}
      className={cn(
        "flex gap-px border border-border",
        mini ? "rounded-md p-px" : "rounded-lg p-0.5",
      )}
    >
      <Tip label={t("chat.chat")}>
        <button
          type="button"
          aria-pressed={view === "chat"}
          aria-label={t("chat.chat")}
          onClick={() => view === "cli" && void closeCli(session.id)}
          className={item(view === "chat")}
        >
          <MessageCircleIcon aria-hidden size={mini ? 12 : 14} />
        </button>
      </Tip>
      {blocked ? (
        <Tip label={t("panes.stopFirst")}>
          <span tabIndex={0}>{cli}</span>
        </Tip>
      ) : (
        <Tip label={t("chat.cli")}>{cli}</Tip>
      )}
    </div>
  );
}
