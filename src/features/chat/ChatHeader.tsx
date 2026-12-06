/**
 * The chat's header: CLI badge, title, account and branch chips, and the
 * Chat/CLI switch (CLI arrives with plan 1c, so it is shown but disabled).
 */
import { useTranslation } from "react-i18next";
import { ClientBadge } from "../../components/ClientBadge";
import { BranchIcon } from "../../components/icons";
import { Tip } from "../../components/ui/tooltip";
import type { Account, ClientKind } from "../../lib/api";

/** Props: what the header shows. */
type Props = {
  client: ClientKind;
  title: string;
  account: Account | undefined;
  branch: string | null;
};

/** The 46px header bar. */
export function ChatHeader({ client, title, account, branch }: Props) {
  const { t } = useTranslation();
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
      <div className="ml-auto flex rounded-lg border border-line2 p-0.5" role="group">
        <span className="rounded-md px-3 py-0.5 text-[12px] text-text shadow-[inset_0_0_0_1.5px_var(--color-amber)]">
          {t("chat.chat")}
        </span>
        <Tip label={t("chat.cliLater")}>
          <button type="button" disabled className="rounded-md px-3 py-0.5 text-[12px] text-faint">
            {t("chat.cli")}
          </button>
        </Tip>
      </div>
    </header>
  );
}
