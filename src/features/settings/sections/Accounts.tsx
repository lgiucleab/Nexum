/**
 * Settings → Accounts: each account with its colour, edit (the same dialog as
 * the rail's ring menu) and remove, then "Set up this device" and sharing one
 * Claude account's config with the others.
 */
import { Button } from "@/components/ui/button";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Account } from "../../../lib/api";
import { useApp } from "../../../stores/app";
import { useSetup } from "../../../stores/setup";
import { AccountDialog } from "../../accounts/AccountDialog";
import { SharedConfigPanel } from "../../accounts/SharedConfigDialog";
import { card } from "../../sync/ui";

/** The Accounts section. */
export function AccountsSection() {
  const { t } = useTranslation();
  const accounts = useApp((s) => s.accounts);
  const removeAccount = useApp((s) => s.removeAccount);
  const [editing, setEditing] = useState<Account | null>(null);
  return (
    <>
      <ul aria-label={t("settings.sections.accounts")} className={`${card} flex flex-col gap-2`}>
        {accounts.map((a) => (
          <li key={a.id} className="flex items-center gap-2.5">
            <span
              aria-hidden
              className="size-2.5 flex-none rounded-full"
              style={{ background: a.color }}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium">{a.name}</div>
              <div className="text-[11.5px] text-faint">{t(`clients.${a.client}`)}</div>
            </div>
            <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(a)}>
              {t("accounts.edit")}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="text-red"
              onClick={() => void removeAccount(a.id)}
            >
              {t("accounts.remove")}
            </Button>
          </li>
        ))}
      </ul>
      {editing && (
        <AccountDialog
          open
          editing={editing}
          onOpenChange={(o) => !o && setEditing(null)}
          onAdded={() => {}}
        />
      )}
      <div className={`${card} flex items-center gap-3`}>
        <p className="flex-1 text-[12.5px] text-muted-foreground">
          {t("settings.accounts.setupBody")}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => useSetup.getState().show()}
        >
          {t("setup.openFromSettings")}
        </Button>
      </div>
      <div className={`${card} flex flex-col gap-3`}>
        <h3 className="text-[13px] font-medium">{t("shared.title")}</h3>
        <p className="text-[12px] text-muted-foreground">{t("shared.body")}</p>
        <SharedConfigPanel />
      </div>
    </>
  );
}
