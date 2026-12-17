/**
 * Settings → Accounts: each account with its ring (the 5-hour usage and the
 * sign-in dot), its status line, Sign in, and a menu with Check status, Edit
 * and Remove; "Add account"; then "Set up this device" and sharing one Claude
 * account's config with the others. This is where the old rail's account
 * rings and their menus live now.
 */
import { Button } from "@/components/ui/button";
import { EllipsisIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu";
import { ClientBadge } from "../../../components/ClientBadge";
import type { Account } from "../../../lib/api";
import { CLIENT_ORDER } from "../../chat/switchTargets";
import { useApp } from "../../../stores/app";
import { useSetup } from "../../../stores/setup";
import { AccountDialog } from "../../accounts/AccountDialog";
import { AccountRing } from "../../accounts/AccountRing";
import { SharedConfigPanel } from "../../accounts/SharedConfigDialog";
import { SignInDialog } from "../../accounts/SignInDialog";
import { ProvidersDialog } from "../../accounts/ProvidersDialog";

/** The Accounts section. */
export function AccountsSection() {
  const { t } = useTranslation();
  const accounts = useApp((s) => s.accounts);
  const status = useApp((s) => s.status);
  const usage = useApp((s) => s.usage);
  const refreshAccount = useApp((s) => s.refreshAccount);
  const removeAccount = useApp((s) => s.removeAccount);
  // `editing: null` adds a new account.
  const [dialog, setDialog] = useState<{ editing: Account | null } | null>(null);
  const [signIn, setSignIn] = useState<Account | null>(null);
  const [providers, setProviders] = useState<Account | null>(null);
  /** Signs in, or opens "Set up this device" when the CLI is missing here. */
  const startSignIn = (a: Account) =>
    void useSetup
      .getState()
      .readyToSignIn(a.client)
      .then((ok) => ok && setSignIn(a));
  /** The account's status line: CLI, sign-in state and 5-hour usage when known. */
  const line = (a: Account) => {
    const s = status[a.id];
    const state =
      s === undefined || s === "unknown"
        ? "accounts.statusUnknown"
        : s.signedIn
          ? "accounts.signedIn"
          : "accounts.signedOutHere";
    // No reading yet (limits arrive with a Claude turn) is not the same as 0%.
    const pct = usage[a.id]?.usage.five_hour_pct;
    return [
      t(`clients.${a.client}`),
      t(state),
      pct == null ? null : t("accounts.fiveHour", { pct: Math.round(pct) }),
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const signedOut = (a: Account) => {
    const s = status[a.id];
    return s !== undefined && s !== "unknown" && !s.signedIn;
  };
  return (
    <>
      <ul aria-label={t("settings.sections.accounts")} className={`flex flex-col gap-1`}>
        {CLIENT_ORDER.flatMap((client) => {
          const group = accounts.filter((a) => a.client === client);
          if (group.length === 0) return [];
          return [
            // The provider's heading, as in the accounts list box; not an account row.
            <li
              key={client}
              role="presentation"
              className="flex items-center gap-2 pt-2 pb-0.5 text-[12px] font-medium text-muted first:pt-0"
            >
              <ClientBadge client={client} size={13} />
              {t(`clients.${client}`)}
            </li>,
            ...group.map((a) => (
              <li key={a.id} className="flex items-center gap-3 py-1">
                <AccountRing
                  account={a}
                  status={status[a.id]}
                  fiveHourPct={usage[a.id]?.usage.five_hour_pct ?? null}
                  // A picture here: the row's menu holds the actions.
                  aria-hidden
                  tabIndex={-1}
                  className="pointer-events-none flex-none"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium">{a.name}</div>
                  <div className="truncate text-[12.5px] text-faint">{line(a)}</div>
                </div>
                {signedOut(a) && (
                  <Button type="button" size="xs" variant="outline" onClick={() => startSignIn(a)}>
                    {t("accounts.signInHere")}
                  </Button>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      aria-label={t("accounts.menu", { name: a.name })}
                    >
                      <EllipsisIcon aria-hidden size={15} />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => startSignIn(a)}>
                      {t(signedOut(a) ? "accounts.signInHere" : "accounts.signIn")}
                    </DropdownMenuItem>
                    {a.client === "open_code" && (
                      <DropdownMenuItem onSelect={() => setProviders(a)}>
                        {t("accounts.providers.open")}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => void refreshAccount(a.id)}>
                      {t("accounts.checkStatus")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setDialog({ editing: a })}>
                      {t("accounts.edit")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-red"
                      onSelect={() => void removeAccount(a.id)}
                    >
                      {t("accounts.remove")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            )),
          ];
        })}
        <li className="flex items-center gap-3 border-t border-border pt-2.5">
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-medium">{t("accounts.add")}</div>
            <div className="text-[12.5px] text-faint">{t("settings.accounts.addBody")}</div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setDialog({ editing: null })}
          >
            {t("settings.accounts.addButton")}
          </Button>
        </li>
      </ul>
      {dialog && (
        <AccountDialog
          open
          editing={dialog.editing}
          onOpenChange={(o) => !o && setDialog(null)}
          // The default login may already be signed in; check it instead of asking again.
          onAdded={(a) => (a.configDir === null ? void refreshAccount(a.id) : startSignIn(a))}
        />
      )}
      {signIn && <SignInDialog account={signIn} onClose={() => setSignIn(null)} />}
      {providers && <ProvidersDialog account={providers} onClose={() => setProviders(null)} />}
      <div className={`flex items-center gap-3`}>
        <p className="flex-1 text-[13.5px] text-muted">{t("settings.accounts.setupBody")}</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => useSetup.getState().show()}
        >
          {t("setup.openFromSettings")}
        </Button>
      </div>
      <div className={`flex flex-col gap-3`}>
        <h3 className="text-[14px] font-medium">{t("shared.title")}</h3>
        <p className="text-[13px] text-muted">{t("shared.body")}</p>
        <SharedConfigPanel />
      </div>
    </>
  );
}
