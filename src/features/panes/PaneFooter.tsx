/**
 * A pane's footer: for a session the mini Chat/CLI switch and the right
 * panel's toggle, branch, account
 * and usage; for a terminal its label; for a command its line and run/stop.
 */
import { useTranslation } from "react-i18next";
import { BranchIcon, PlayIcon, StopIcon } from "../../components/icons";
import type { Session } from "../../lib/api";
import { useApp } from "../../stores/app";
import { PanelToggle } from "../changes/RightPanel";
import type { PaneContent } from "../../stores/layout";
import { UsageMeter } from "./UsageMeter";
import { ViewSwitch } from "./ViewSwitch";

/** Props: what the pane shows, and its session when it shows one. */
type Props = { content: NonNullable<PaneContent>; session?: Session };

/** The 30px footer bar. */
export function PaneFooter({ content, session }: Props) {
  const { t } = useTranslation();
  const account = useApp((s) => s.accounts.find((a) => a.id === session?.accountId));
  const usage = useApp((s) => (session ? s.usage[session.accountId] : undefined));
  const command = useApp((s) =>
    content.kind === "command"
      ? Object.values(s.commands)
          .flat()
          .find((c) => c.id === content.id)
      : undefined,
  );
  const running = useApp((s) =>
    content.kind === "command" ? s.running[`command:${content.id}`] : false,
  );
  const runCommand = useApp((s) => s.runCommand);
  const stopCommand = useApp((s) => s.stopCommand);

  return (
    <footer className="flex h-[30px] flex-none items-center gap-2.5 border-t border-border px-2.5 text-[11px] whitespace-nowrap text-faint">
      {content.kind === "session" && session && (
        <>
          {/* A chat from another device has no CLI view here (read-only). */}
          {!session.originDevice && <ViewSwitch session={session} view={content.view} mini />}
          <PanelToggle />
          {session.branch && (
            <span className="flex items-center gap-1 font-mono">
              <BranchIcon width="10" height="10" />
              {session.branch}
            </span>
          )}
          {account && <span>{account.name}</span>}
          <UsageMeter usage={usage} />
        </>
      )}
      {content.kind === "terminal" && <span>{t("panes.terminal")}</span>}
      {content.kind === "command" && command && (
        <>
          <span className="truncate font-mono">{command.command}</span>
          <button
            type="button"
            aria-label={running ? t("panes.stop") : t("panes.run")}
            onClick={() => void (running ? stopCommand(command.id) : runCommand(command.id))}
            className="ml-auto text-muted-foreground hover:text-foreground"
          >
            {running ? <StopIcon width="12" height="12" /> : <PlayIcon width="12" height="12" />}
          </button>
        </>
      )}
    </footer>
  );
}
