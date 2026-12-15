/**
 * Settings → Profile → Delete account: a row with a destructive button and a
 * dialog that says what goes and what stays, and asks for the word `delete`.
 * On success the sync store signs this computer out and the gate shows the
 * sign-in screen; on failure the dialog shows the error and nothing changes.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { ApiError } from "../../../lib/api";
import { useSync } from "../../../stores/sync";
import { footer } from "../../sync/ui";

/** The word the user types to enable the delete button (the same in every language). */
const WORD = "delete";

/** The Delete account row and its confirmation dialog. */
export function DeleteAccount() {
  const { t } = useTranslation();
  const deleteAccount = useSync((s) => s.deleteAccount);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Opens or closes the dialog, clearing what was typed and any old error. */
  const toggle = (next: boolean) => {
    setOpen(next);
    setTyped("");
    setError(null);
  };

  /** Deletes the account; the dialog goes away with the signed-in UI on success. */
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteAccount();
    } catch (e) {
      const code = (e as Partial<ApiError>).code;
      setError(t(`errors.${code ?? "unknown"}`, { defaultValue: t("errors.unknown") }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center justify-between gap-6 py-3.5">
      <div className="min-w-0">
        <div className="text-[14px]">{t("settings.deleteAccount.button")}</div>
        <p className="mt-0.5 text-[13.5px] text-muted-foreground">
          {t("settings.deleteAccount.body")}
        </p>
      </div>
      <Button type="button" size="sm" variant="destructive" onClick={() => toggle(true)}>
        {t("settings.deleteAccount.button")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => !busy && toggle(o)}>
        <DialogContent className="w-[480px]">
          <DialogTitle className="text-[16px]">{t("settings.deleteAccount.title")}</DialogTitle>
          <DialogDescription className="space-y-1.5 text-[13.5px]">
            <span className="block">{t("settings.deleteAccount.goes")}</span>
            <span className="block">{t("settings.deleteAccount.stays")}</span>
            <span className="block font-medium">{t("settings.deleteAccount.irreversible")}</span>
          </DialogDescription>
          <Input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            aria-label={t("settings.deleteAccount.hint")}
            placeholder={t("settings.deleteAccount.hint")}
            autoComplete="off"
          />
          {error && (
            <p role="alert" className="text-[13.5px] text-red">
              {error}
            </p>
          )}
          <div className={footer}>
            <Button type="button" variant="outline" disabled={busy} onClick={() => toggle(false)}>
              {t("settings.deleteAccount.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy || typed.trim().toLowerCase() !== WORD}
              onClick={() => void run()}
            >
              {t("settings.deleteAccount.confirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
