/**
 * The left rail: Nexum's mark, one ring per account (with its menu), add
 * account, the limits and plugins screens, and settings (language, sync,
 * shared config, notifications).
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon, GaugeIcon, GearIcon, PlusIcon, PuzzleIcon } from "../../components/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Tip } from "../../components/ui/tooltip";
import type { Account } from "../../lib/api";
import { setLanguage } from "../../i18n";
import { setTheme, useThemePref } from "../../lib/theme";
import { useUpdates } from "../updates/store";
import { useApp } from "../../stores/app";
import { useSync } from "../../stores/sync";
import { ApproveDevice } from "../sync/ApproveDevice";
import { NotificationsDialog } from "../notifications/NotificationsDialog";
import { PhoneDialog } from "../phone/PhoneDialog";
import { SyncDialog } from "../sync/SyncSettings";
import { AccountDialog } from "./AccountDialog";
import { AccountRing } from "./AccountRing";
import { useSetup } from "../../stores/setup";
import { SharedConfigDialog } from "./SharedConfigDialog";
import { SignInDialog } from "./SignInDialog";

/** The rail column. */
export function Rail() {
  const { t, i18n } = useTranslation();
  const theme = useThemePref();
  const accounts = useApp((s) => s.accounts);
  const status = useApp((s) => s.status);
  const usage = useApp((s) => s.usage);
  const refreshAccount = useApp((s) => s.refreshAccount);
  const removeAccount = useApp((s) => s.removeAccount);
  const screen = useApp((s) => s.screen);
  const setScreen = useApp((s) => s.setScreen);
  const [dialog, setDialog] = useState<{ editing: Account | null } | null>(null);
  const [signIn, setSignIn] = useState<Account | null>(null);
  const [sharing, setSharing] = useState(false);
  const [phoning, setPhoning] = useState(false);
  const [notifying, setNotifying] = useState(false);
  /** Signs in, or opens "Set up this device" when the CLI is missing here. */
  const startSignIn = (a: Account) =>
    void useSetup
      .getState()
      .readyToSignIn(a.client)
      .then((ok) => ok && setSignIn(a));
  const setSyncOpen = useSync((s) => s.setDialogOpen);

  /** Whether the account is known to have no login on this device. */
  const signedOut = (a: Account) => {
    const s = status[a.id];
    return s !== undefined && s !== "unknown" && !s.signedIn;
  };

  /** The tooltip under an account's ring. */
  const label = (a: Account) => {
    const s = status[a.id];
    const state =
      s === undefined || s === "unknown"
        ? "accounts.statusUnknown"
        : s.signedIn
          ? "accounts.signedIn"
          : "accounts.signedOutHere";
    const pct = Math.round(usage[a.id]?.usage.five_hour_pct ?? 0);
    return (
      <>
        {t("accounts.ring", { name: a.name, client: t(`clients.${a.client}`), pct })}
        <span className="block text-faint">{t(state)}</span>
      </>
    );
  };

  return (
    <nav
      aria-label={t("shell.rail")}
      className="flex w-14 flex-none flex-col items-center gap-3 border-r border-border py-2.5"
    >
      <div className="grid h-8 w-8 place-items-center rounded-[9px] bg-gradient-to-br from-primary to-[#c2410c] font-bold text-[#111]">
        {t("app.title").slice(0, 1)}
      </div>
      <div className="h-1.5" />
      {accounts.map((a) => (
        <DropdownMenu key={a.id}>
          <Tip label={label(a)}>
            <DropdownMenuTrigger asChild>
              <AccountRing
                account={a}
                status={status[a.id]}
                fiveHourPct={usage[a.id]?.usage.five_hour_pct ?? null}
                aria-label={a.name}
              />
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent side="right" align="start">
            <DropdownMenuLabel>{a.name}</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => startSignIn(a)}>
              {t(signedOut(a) ? "accounts.signInHere" : "accounts.signIn")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void refreshAccount(a.id)}>
              {t("accounts.checkStatus")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setDialog({ editing: a })}>
              {t("accounts.edit")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-red" onSelect={() => void removeAccount(a.id)}>
              {t("accounts.remove")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ))}
      <Tip label={t("accounts.add")}>
        <button
          type="button"
          aria-label={t("accounts.add")}
          onClick={() => setDialog({ editing: null })}
          className="grid h-[30px] w-[30px] place-items-center rounded-lg border border-dashed border-input text-faint hover:text-foreground"
        >
          <PlusIcon />
        </button>
      </Tip>
      <Tip label={t("limits.title")}>
        <button
          type="button"
          aria-label={t("limits.title")}
          aria-pressed={screen === "limits"}
          onClick={() => setScreen(screen === "limits" ? "work" : "limits")}
          className="mt-auto grid h-8 w-8 place-items-center rounded-lg border border-transparent text-muted-foreground hover:text-foreground aria-pressed:border-primary/35 aria-pressed:bg-primary-soft aria-pressed:text-primary"
        >
          <GaugeIcon />
        </button>
      </Tip>
      <Tip label={t("market.title")}>
        <button
          type="button"
          aria-label={t("market.title")}
          aria-pressed={screen === "plugins"}
          onClick={() => setScreen(screen === "plugins" ? "work" : "plugins")}
          className="grid h-8 w-8 place-items-center rounded-lg border border-transparent text-muted-foreground hover:text-foreground aria-pressed:border-primary/35 aria-pressed:bg-primary-soft aria-pressed:text-primary"
        >
          <PuzzleIcon />
        </button>
      </Tip>
      <DropdownMenu>
        <Tip label={t("settings.title")}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t("settings.title")}
              className="grid h-7 w-7 place-items-center rounded-[7px] border border-input text-muted-foreground hover:text-foreground"
            >
              <GearIcon />
            </button>
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent side="right" align="end">
          <DropdownMenuLabel>{t("settings.theme")}</DropdownMenuLabel>
          {(["system", "dark", "light"] as const).map((pref) => (
            <DropdownMenuItem
              key={pref}
              role="menuitemradio"
              aria-checked={theme === pref}
              onSelect={() => setTheme(pref)}
            >
              <span className="w-3">{theme === pref && <CheckIcon width={11} height={11} />}</span>
              {t(`settings.${pref}`)}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t("settings.language")}</DropdownMenuLabel>
          {(["en", "es"] as const).map((lng) => (
            <DropdownMenuItem
              key={lng}
              role="menuitemradio"
              aria-checked={i18n.language === lng}
              onSelect={() => setLanguage(lng)}
            >
              <span className="w-3">
                {i18n.language === lng && <CheckIcon width={11} height={11} />}
              </span>
              {t(`settings.${lng}`)}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setSyncOpen(true)}>{t("sync.menu")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setPhoning(true)}>{t("phone.menu")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setSharing(true)}>{t("shared.menu")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setNotifying(true)}>
            {t("notify.menu")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void useUpdates.getState().checkNow(true)}>
            {t("updates.menu")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => useSetup.getState().show()}>
            {t("setup.openFromSettings")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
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
      {sharing && <SharedConfigDialog onClose={() => setSharing(false)} />}
      {notifying && <NotificationsDialog onClose={() => setNotifying(false)} />}
      {phoning && <PhoneDialog onClose={() => setPhoning(false)} />}
      <SyncDialog />
      <ApproveDevice />
    </nav>
  );
}
