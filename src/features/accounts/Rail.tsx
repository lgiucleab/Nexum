/**
 * The left rail: Nexum's mark, one ring per account (with its menu), add
 * account, the limits and plugins screens, and at the bottom the user's
 * avatar, which opens the Settings page on Profile.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { GaugeIcon, PlusIcon, PuzzleIcon } from "../../components/icons";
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
import { useApp } from "../../stores/app";
import { useSidebar } from "../../stores/sidebar";
import { SidebarToggle } from "../sidebar/SidebarToggle";
import { AccountDialog } from "./AccountDialog";
import { AccountRing } from "./AccountRing";
import { useSetup } from "../../stores/setup";
import { useSettings } from "../../stores/settings";
import { UserAvatar } from "../settings/sections/Profile";
import { SignInDialog } from "./SignInDialog";

/** The rail column. */
export function Rail() {
  const { t } = useTranslation();
  const accounts = useApp((s) => s.accounts);
  const collapsed = useSidebar((s) => s.collapsed);
  const status = useApp((s) => s.status);
  const usage = useApp((s) => s.usage);
  const refreshAccount = useApp((s) => s.refreshAccount);
  const removeAccount = useApp((s) => s.removeAccount);
  const screen = useApp((s) => s.screen);
  const setScreen = useApp((s) => s.setScreen);
  const [dialog, setDialog] = useState<{ editing: Account | null } | null>(null);
  const [signIn, setSignIn] = useState<Account | null>(null);
  const settingsOpen = useSettings((s) => s.open);
  const showSettings = useSettings((s) => s.show);
  const closeSettings = useSettings((s) => s.close);
  const profile = useSettings((s) => s.profile);
  const loadProfile = useSettings((s) => s.loadProfile);
  useEffect(() => void loadProfile(), [loadProfile]);
  /** Signs in, or opens "Set up this device" when the CLI is missing here. */
  const startSignIn = (a: Account) =>
    void useSetup
      .getState()
      .readyToSignIn(a.client)
      .then((ok) => ok && setSignIn(a));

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
    // No reading yet (limits arrive with a Claude turn) is not the same as 0%.
    const pct = usage[a.id]?.usage.five_hour_pct;
    const client = t(`clients.${a.client}`);
    return (
      <>
        {pct == null
          ? t("accounts.ringNoUsage", { name: a.name, client })
          : t("accounts.ring", { name: a.name, client, pct: Math.round(pct) })}
        <span className="block text-faint">{t(state)}</span>
      </>
    );
  };

  return (
    <nav
      aria-label={t("shell.rail")}
      className="flex w-14 flex-none flex-col items-center gap-3 border-r border-border bg-background py-2.5"
    >
      <div className="grid h-8 w-8 place-items-center rounded-[9px] bg-primary font-bold text-primary-foreground">
        {t("app.title").slice(0, 1)}
      </div>
      <div className="h-1.5" />
      {/* The rail is always visible at tablet and desktop width, so it is the way back from any screen. */}
      {collapsed && <SidebarToggle show />}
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
          aria-pressed={!settingsOpen && screen === "limits"}
          onClick={() => setScreen(!settingsOpen && screen === "limits" ? "work" : "limits")}
          className="mt-auto grid h-8 w-8 place-items-center rounded-lg border border-transparent text-muted-foreground hover:text-foreground aria-pressed:border-primary/35 aria-pressed:bg-primary-soft aria-pressed:text-primary"
        >
          <GaugeIcon />
        </button>
      </Tip>
      <Tip label={t("market.title")}>
        <button
          type="button"
          aria-label={t("market.title")}
          aria-pressed={!settingsOpen && screen === "plugins"}
          onClick={() => setScreen(!settingsOpen && screen === "plugins" ? "work" : "plugins")}
          className="grid h-8 w-8 place-items-center rounded-lg border border-transparent text-muted-foreground hover:text-foreground aria-pressed:border-primary/35 aria-pressed:bg-primary-soft aria-pressed:text-primary"
        >
          <PuzzleIcon />
        </button>
      </Tip>
      <Tip label={t("settings.open")}>
        <button
          type="button"
          aria-label={t("settings.open")}
          aria-pressed={settingsOpen}
          onClick={() => (settingsOpen ? closeSettings() : showSettings("profile"))}
          className="rounded-full ring-1 ring-input hover:ring-muted-foreground aria-pressed:ring-primary"
        >
          <UserAvatar profile={profile} className="size-7" />
        </button>
      </Tip>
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
    </nav>
  );
}
