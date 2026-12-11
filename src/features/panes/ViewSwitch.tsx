/**
 * The Chat · CLI · IDE switch: shows a session as Nexum's chat, as the real
 * CLI in a terminal, or as an IDE on its folder. Used in the full chat header
 * and, smaller, in pane footers.
 */
import { useTranslation } from "react-i18next";
import { Tip } from "../../components/ui/tooltip";
import type { Session } from "../../lib/api";
import { cn } from "../../lib/cn";
import { useApp } from "../../stores/app";

/** Props: the session, the view it shows now, and whether to draw the small version. */
type Props = { session: Session; view: "chat" | "cli" | "ide"; mini?: boolean };

/** Three buttons, the active one highlighted. Opening the CLI waits for a running turn. */
export function ViewSwitch({ session, view, mini = false }: Props) {
  const { t } = useTranslation();
  const openCli = useApp((s) => s.openCli);
  const closeCli = useApp((s) => s.closeCli);
  const showView = useApp((s) => s.showView);
  // Two CLIs on one conversation would fork it, so the chat's turn must end first.
  const blocked = view !== "cli" && session.status === "running";
  const item = (on: boolean) =>
    cn(
      mini ? "rounded px-2 py-px text-[11px]" : "rounded-md px-3 py-0.5 text-[12px]",
      on
        ? mini
          ? "bg-primary-soft text-primary"
          : "text-foreground shadow-[inset_0_0_0_1.5px_var(--color-primary)]"
        : "text-muted-foreground enabled:hover:text-foreground disabled:text-faint",
    );
  const cli = (
    <button
      type="button"
      disabled={blocked}
      aria-pressed={view === "cli"}
      onClick={() => view !== "cli" && void openCli(session.id)}
      className={item(view === "cli")}
    >
      {t("chat.cli")}
    </button>
  );
  return (
    <div
      role="group"
      aria-label={t("panes.viewSwitch")}
      className={cn("flex border border-input", mini ? "rounded-md p-px" : "rounded-lg p-0.5")}
    >
      <button
        type="button"
        aria-pressed={view === "chat"}
        onClick={() =>
          view === "cli"
            ? void closeCli(session.id)
            : view === "ide" && void showView(session.id, "chat")
        }
        className={item(view === "chat")}
      >
        {t("chat.chat")}
      </button>
      {blocked ? (
        <Tip label={t("panes.stopFirst")}>
          <span tabIndex={0}>{cli}</span>
        </Tip>
      ) : (
        cli
      )}
      <button
        type="button"
        aria-pressed={view === "ide"}
        onClick={() => view !== "ide" && void showView(session.id, "ide")}
        className={item(view === "ide")}
      >
        {t("chat.ide")}
      </button>
    </div>
  );
}
