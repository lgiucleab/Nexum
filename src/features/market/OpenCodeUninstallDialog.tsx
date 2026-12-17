/**
 * OpenCode has no uninstall command, so uninstalling is the user's edit of
 * their own config file: Nexum opens the file and, once the user says it is
 * done, forgets the package it recorded at install.
 */
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import { marketForget, marketOpenOpencodeConfig } from "../../lib/api";
import { useApp } from "../../stores/app";

/** The steps for `pkg` in account `accountId`; `onClose` runs after either way out. */
export function OpenCodeUninstallDialog({
  accountId,
  pkg,
  onClose,
}: {
  accountId: string;
  pkg: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  /** Runs `call`; a rejection goes to the error bar. */
  const attempt = async (call: () => Promise<void>) => {
    try {
      await call();
      return true;
    } catch (e) {
      useApp.setState({ error: e as { code: string; message: string } });
      return false;
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[480px]">
        <DialogTitle>{t("market.ocUninstallTitle")}</DialogTitle>
        <DialogDescription>{t("market.ocUninstallBody")}</DialogDescription>
        <code className="rounded-[7px] border border-input bg-code px-2.5 py-2 font-mono text-[13px] break-all">
          {pkg}
        </code>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => void attempt(() => marketOpenOpencodeConfig(accountId))}
            className="rounded-[7px] border border-input bg-default px-3 py-1.5"
          >
            {t("market.openConfig")}
          </button>
          <button
            type="button"
            onClick={async () => {
              if (await attempt(() => marketForget(accountId, pkg))) onClose();
            }}
            className="rounded-[7px] bg-primary px-3 py-1.5 font-semibold text-primary-foreground"
          >
            {t("market.iRemovedIt")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
