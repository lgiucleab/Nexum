/**
 * The chat's header: CLI badge, title, account and branch chips, and the
 * Chat/CLI switch when the chat is a saved session.
 */
import type { ReactNode } from "react";
import { ClientBadge } from "../../components/ClientBadge";
import { BranchIcon } from "../../components/icons";
import type { Account, ClientKind } from "../../lib/api";

/** Props: what the header shows. */
type Props = {
  client: ClientKind;
  title: string;
  account: Account | undefined;
  branch: string | null;
  /** The Chat/CLI switch, or null for a draft. */
  viewSwitch: ReactNode;
};

/** The 46px header bar. */
export function ChatHeader({ client, title, account, branch, viewSwitch }: Props) {
  return (
    <header className="flex h-[46px] flex-none items-center gap-2.5 border-b border-line px-3.5 whitespace-nowrap">
      <ClientBadge client={client} color={account?.color ?? "#64646c"} />
      <b className="truncate font-semibold">{title}</b>
      {account && (
        <span className="rounded-md border border-line2 px-2 py-px font-mono text-[11.5px] text-dim">
          {account.name}
        </span>
      )}
      {branch && (
        <span className="flex items-center gap-1 rounded-md border border-line2 px-2 py-px font-mono text-[11.5px] text-dim">
          <BranchIcon width="11" height="11" />
          {branch}
        </span>
      )}
      <div className="ml-auto">{viewSwitch}</div>
    </header>
  );
}
