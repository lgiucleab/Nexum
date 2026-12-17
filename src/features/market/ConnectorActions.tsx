/**
 * "Add connector": opens the CLI's own `mcp add` in the built-in terminal for
 * one account, so keys and secrets are typed into the CLI, never into Nexum.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PlusIcon } from "../../components/icons";
import type { Account } from "../../lib/api";
import { TerminalQueueDialog } from "./TerminalQueueDialog";

/** The button and its terminal; `onDone` runs when the terminal closes. */
export function ConnectorActions({ account, onDone }: { account: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex flex-none items-center gap-1.5 rounded-[7px] whitespace-nowrap border border-input bg-default px-2.5 py-1 text-[13px]"
      >
        <PlusIcon width={12} height={12} />
        {t("market.addConnector")}
      </button>
      {open && (
        <TerminalQueueDialog
          accounts={[account]}
          action={{ kind: "addConnector" }}
          hint={t("market.connectorHint")}
          onDone={() => {
            setOpen(false);
            onDone();
          }}
        />
      )}
    </>
  );
}
