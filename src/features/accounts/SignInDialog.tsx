/**
 * Sign-in for an account: the official `claude auth login` running in the
 * built-in terminal with the account's own settings folder (rule 2: Nexum
 * never touches the credentials, the CLI does it all).
 */
import { Channel } from "@tauri-apps/api/core";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Terminal } from "../../components/LazyTerminal";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import { accountsLogin, type Account, type PtyMessage } from "../../lib/api";
import { useApp } from "../../stores/app";

/** The sign-in dialog for `account`; closing it re-checks the account's status. */
export function SignInDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const { t } = useTranslation();
  const refreshAccount = useApp((s) => s.refreshAccount);
  const open = useCallback(
    (cols: number, rows: number, ch: Channel<PtyMessage>) =>
      accountsLogin(account.id, cols, rows, ch),
    [account.id],
  );
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (o) return;
        void refreshAccount(account.id);
        onClose();
      }}
    >
      <DialogContent className="w-[720px]">
        <DialogTitle>{t("accounts.signInTitle", { name: account.name })}</DialogTitle>
        <DialogDescription>{t("accounts.signInHint")}</DialogDescription>
        <div className="h-[380px] overflow-hidden rounded-lg border border-input bg-background">
          <Terminal open={open} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
