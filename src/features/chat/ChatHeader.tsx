/**
 * The chat's header: CLI badge, title, account and branch chips, and the
 * Chat/CLI switch when the chat is a saved session, plus actions (Hand off, Compare).
 */
import type { ReactNode } from "react";
import { ClientBadge } from "../../components/ClientBadge";
import { BranchIcon } from "../../components/icons";
import type { Account, ClientKind } from "../../lib/api";
import { accountMark } from "../accounts/mark";

/** Props: what the header shows. */
type Props = {
  client: ClientKind;
  title: string;
  account: Account | undefined;
  branch: string | null;
  /** The Chat/CLI switch, or null for a draft. */
  viewSwitch: ReactNode;
  /** Buttons before the switch (Hand off, Compare). */
  actions?: ReactNode;
};

/** The 46px header bar. */
export function ChatHeader({ client, title, account, branch, viewSwitch, actions }: Props) {
  return (
    <header className="flex h-[46px] flex-none items-center gap-2.5 border-b border-border px-3.5 whitespace-nowrap">
      <ClientBadge client={client} color={account?.color ?? "#64646c"} />
      <b className="truncate font-semibold">{title}</b>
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
      </div>
    </header>
  );
}
