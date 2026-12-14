/**
 * The chat's header: CLI badge, "project / title" breadcrumb, account and branch chips, and the
 * Chat/CLI switch when the chat is a saved session with the right panel's
 * toggle right after it, plus actions (Compare). While the sidebar is hidden it
 * also holds the show-sidebar and panes buttons.
 */
import type { ReactNode } from "react";
import { ClientBadge } from "../../components/ClientBadge";
import { BranchIcon } from "../../components/icons";
import type { Account, ClientKind } from "../../lib/api";
import { useSidebar } from "../../stores/sidebar";
import { PanelToggle } from "../changes/RightPanel";
import { SidebarToggle } from "../sidebar/SidebarToggle";
import { LayoutSwitch } from "../panes/LayoutSwitch";
import { cn } from "../../lib/cn";
import { isMac } from "../../lib/platform";
import { accountMark } from "../accounts/mark";

/** Breadcrumb separator: punctuation, not a translatable string. */
const SEP = "/";

/** Props: what the header shows. */
type Props = {
  client: ClientKind;
  /** Project name for the breadcrumb; empty when the session has no project. */
  projectName: string;
  title: string;
  account: Account | undefined;
  branch: string | null;
  /** The Chat/CLI switch, or null for a draft. */
  viewSwitch: ReactNode;
  /** Buttons before the switch (Compare). */
  actions?: ReactNode;
};

/** The 46px header bar. */
export function ChatHeader({
  client,
  projectName,
  title,
  account,
  branch,
  viewSwitch,
  actions,
}: Props) {
  const collapsed = useSidebar((s) => s.collapsed);
  return (
    <header
      // With the sidebar hidden this row is the window's top edge: it drags the window and,
      // on macOS, leaves room for the traffic lights.
      data-tauri-drag-region={collapsed || undefined}
      className={cn(
        "flex h-[46px] flex-none items-center gap-2.5 border-b border-border px-3.5 whitespace-nowrap",
        collapsed && isMac && "pl-[84px]",
      )}
    >
      {collapsed && (
        <>
          <SidebarToggle show />
          <LayoutSwitch />
        </>
      )}
      <ClientBadge client={client} />
      {projectName && (
        <>
          <span className="min-w-0 max-w-[30%] truncate text-muted-foreground">{projectName}</span>
          <span className="text-faint">{SEP}</span>
        </>
      )}
      <b className="min-w-0 truncate font-medium text-foreground">{title}</b>
      {account && (
        <span className="flex items-center gap-1.5 rounded-md border border-input px-2 py-px font-mono text-[11.5px] text-muted-foreground">
          <span style={{ color: account.color }}>{accountMark(account)}</span>
          {account.name}
        </span>
      )}
      {branch && (
        <span className="flex items-center gap-1 rounded-md border border-input px-2 py-px font-mono text-[11.5px] text-muted-foreground">
          <BranchIcon width="11" height="11" />
          {branch}
        </span>
      )}
      <div className="ml-auto flex items-center gap-1.5">
        {actions}
        {viewSwitch}
        <PanelToggle />
      </div>
    </header>
  );
}
