/**
 * The profile button at the bottom of the sidebar: the user's picture and
 * name, opening a short menu (email, Upgrade to Pro while signed in,
 * Settings ⌘,, and Log out while signed in to sync). Everything else lives in
 * Settings. Also holds the ⌘, (Ctrl+,) shortcut that opens Settings.
 *
 * The menu is Radix with the old shadcn look (the owner prefers it to
 * HeroUI's), in the theme's tokens.
 */
import { ChevronsUpDownIcon, LogOutIcon, SettingsIcon, SparklesIcon } from "lucide-react";
import { DropdownMenu as M } from "radix-ui";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { modHeld, modLabel } from "../../lib/platform";
import { useSettings } from "../../stores/settings";
import { usePro } from "../../stores/pro";
import { useSync } from "../../stores/sync";
import { UserAvatar } from "../settings/sections/Profile";

/** The Settings shortcut as written on this OS ("⌘," or "Ctrl,"). */
const SETTINGS_KEYS = modLabel + ",";

/** One menu row; `data-[highlighted]` marks keyboard and hover focus. */
const ITEM =
  "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[14px] outline-none data-[highlighted]:bg-default [&_svg]:size-[15px] [&_svg]:flex-none [&_svg]:text-muted";

/** Opens Settings on ⌘, / Ctrl+, from anywhere, like most desktop apps. */
export function useSettingsShortcut() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!modHeld(e) || e.key !== ",") return;
      e.preventDefault();
      useSettings.getState().show();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}

/** The button and its menu. */
export function ProfileMenu() {
  const { t } = useTranslation();
  const profile = useSettings((s) => s.profile);
  const loadProfile = useSettings((s) => s.loadProfile);
  const show = useSettings((s) => s.show);
  const signedIn = useSync((s) => !!s.status?.signedIn);
  const isPro = usePro((s) => !!s.plan?.pro);
  useEffect(() => void loadProfile(), [loadProfile]);
  // The menu says "Upgrade to Pro" or "Nexum Pro" from the account's plan.
  useEffect(() => {
    if (signedIn) void usePro.getState().load();
  }, [signedIn]);
  useSettingsShortcut();
  const name = profile?.alias || profile?.name || profile?.email || t("settings.profile.noName");
  return (
    <M.Root>
      <M.Trigger asChild>
        <button
          type="button"
          aria-label={t("profileMenu.open")}
          className="mx-2 my-2 flex w-[calc(100%-16px)] items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-default data-[state=open]:bg-default"
        >
          <UserAvatar profile={profile} className="size-7 flex-none" />
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{name}</span>
          <ChevronsUpDownIcon aria-hidden size={14} className="flex-none text-faint" />
        </button>
      </M.Trigger>
      <M.Portal>
        <M.Content
          side="top"
          align="start"
          sideOffset={6}
          className="z-50 w-[240px] rounded-[10px] border border-border bg-overlay p-1 text-foreground shadow-[0_8px_30px_rgba(0,0,0,0.35)]"
        >
          {profile?.email && (
            <M.Label className="truncate px-2 py-1 text-[12px] text-faint">{profile.email}</M.Label>
          )}
          {signedIn && (
            <M.Item className={ITEM} onSelect={() => usePro.getState().show()}>
              <SparklesIcon aria-hidden />
              {isPro ? t("profileMenu.pro") : t("profileMenu.upgrade")}
            </M.Item>
          )}
          <M.Item className={ITEM} onSelect={() => show()}>
            <SettingsIcon aria-hidden />
            {t("settings.title")}
            <span className="ml-auto pl-4 font-mono text-[12.5px] text-faint">{SETTINGS_KEYS}</span>
          </M.Item>
          {signedIn && (
            <>
              <M.Separator className="my-1 h-px bg-border" />
              <M.Item className={ITEM} onSelect={() => void useSync.getState().signOut()}>
                <LogOutIcon aria-hidden />
                {t("profileMenu.logOut")}
              </M.Item>
            </>
          )}
        </M.Content>
      </M.Portal>
    </M.Root>
  );
}
