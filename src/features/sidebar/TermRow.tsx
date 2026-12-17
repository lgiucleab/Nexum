/**
 * The sidebar's terminal and saved-command rows: a run dot, the label, the
 * ⌘n shortcut and a small menu. Rows can be dragged onto panes.
 */
import type { DragEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DotsIcon } from "../../components/icons";
import { Kbd } from "../../components/Kbd";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import type { SavedCommand } from "../../lib/api";
import { cn } from "../../lib/cn";
import { modLabel } from "../../lib/platform";
import { focusedContent, useApp } from "../../stores/app";
import type { PaneContent } from "../../stores/layout";
import { sameThing } from "../../stores/layout";
import { dragContent } from "../panes/drag";

/** Props of the shared row. */
type Props = {
  label: string;
  /** Command lines are shown in the mono font. */
  mono: boolean;
  running: boolean;
  shortcut: number | null;
  active: boolean;
  onOpen: () => void;
  onDragStart: (e: DragEvent) => void;
  /** The menu's items. */
  menu: ReactNode;
};

/** One row: ● running or ○ stopped, the label, ⌘n, and ⋯ for the menu. */
export function TermRow({
  label,
  mono,
  running,
  shortcut,
  active,
  onOpen,
  onDragStart,
  menu,
}: Props) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "group mx-2 my-px flex w-[calc(100%-16px)] items-center gap-1 rounded-[7px] border border-transparent pr-1",
        active ? "border-input bg-default" : "hover:bg-default/60",
      )}
    >
      <button
        type="button"
        draggable
        onDragStart={onDragStart}
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-left"
      >
        <span
          aria-label={running ? t("sidebar.running") : t("sidebar.stopped")}
          className={cn("text-[11px]", running ? "text-green" : "text-faint")}
        >
          {running ? t("sidebar.runDot") : t("sidebar.stopDot")}
        </span>
        <span className={cn("truncate", mono && "font-mono text-[13px]")}>{label}</span>
      </button>
      {shortcut !== null && <Kbd>{modLabel + shortcut}</Kbd>}
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={t("sidebar.rowMenu")}
          className="rounded p-0.5 text-faint opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100 aria-expanded:opacity-100"
        >
          <DotsIcon width="12" height="12" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Whether the focused pane shows `content`. */
function useFocused(content: PaneContent): boolean {
  return useApp((s) => sameThing(focusedContent(s), content));
}

/** A saved command: click runs it (or shows it when it already runs). */
export function CommandRow({
  command,
  shortcut,
}: {
  command: SavedCommand;
  shortcut: number | null;
}) {
  const { t } = useTranslation();
  const content: PaneContent = { kind: "command", id: command.id };
  const running = useApp((s) => s.running[`command:${command.id}`] ?? false);
  const active = useFocused(content);
  const runCommand = useApp((s) => s.runCommand);
  const stopCommand = useApp((s) => s.stopCommand);
  const removeCommand = useApp((s) => s.removeCommand);
  return (
    <TermRow
      label={command.command}
      mono
      running={running}
      shortcut={shortcut}
      active={active}
      onOpen={() => void runCommand(command.id)}
      onDragStart={(e) => dragContent(e, content)}
      menu={
        <>
          <DropdownMenuItem disabled={running} onSelect={() => void runCommand(command.id)}>
            {t("panes.run")}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!running} onSelect={() => void stopCommand(command.id)}>
            {t("panes.stop")}
          </DropdownMenuItem>
          <DropdownMenuItem className="text-red" onSelect={() => void removeCommand(command.id)}>
            {t("sidebar.removeCommand")}
          </DropdownMenuItem>
        </>
      }
    />
  );
}

/** An open shell, titled "Terminal n". */
export function TerminalRow({
  id,
  n,
  shortcut,
}: {
  id: string;
  n: number;
  shortcut: number | null;
}) {
  const { t } = useTranslation();
  const content: PaneContent = { kind: "terminal", id };
  const running = useApp((s) => s.running[`terminal:${id}`] ?? false);
  const active = useFocused(content);
  const open = useApp((s) => s.open);
  const closeTerminal = useApp((s) => s.closeTerminal);
  return (
    <TermRow
      label={t("sidebar.terminalN", { n })}
      mono={false}
      running={running}
      shortcut={shortcut}
      active={active}
      onOpen={() => void open(content)}
      onDragStart={(e) => dragContent(e, content)}
      menu={
        <DropdownMenuItem className="text-red" onSelect={() => void closeTerminal(id)}>
          {t("sidebar.closeTerminal")}
        </DropdownMenuItem>
      }
    />
  );
}
