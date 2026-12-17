/**
 * The profile button at the bottom of the sidebar: the user's picture and
 * name, opening a menu with Upgrade to Pro (signed in), Settings (⌘,), Profile, Language, Help, feedback,
 * Limits, Plugins, the phone app, a "More" submenu with the less-used
 * screens, and Log out (only while signed in to sync). Also holds the ⌘,
 * (Ctrl+,) shortcut that opens Settings.
 */
import { Button as HeroButton, ButtonGroup } from "@heroui/react";
import {
  BookOpenIcon,
  BugIcon,
  CheckIcon,
  ChevronsUpDownIcon,
  DownloadIcon,
  EllipsisIcon,
  GaugeIcon,
  GlobeIcon,
  InfoIcon,
  LaptopIcon,
  LogOutIcon,
  MessageCircleIcon,
  PuzzleIcon,
  RefreshCwIcon,
  SettingsIcon,
  SmartphoneIcon,
  SparklesIcon,
  UserIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { setLanguage } from "../../i18n";
import { openLink } from "../../lib/api";
import { modHeld, modLabel } from "../../lib/platform";
import { useSettings } from "../../stores/settings";
import { useSetup } from "../../stores/setup";
import { usePro } from "../../stores/pro";
import { useSync } from "../../stores/sync";
import { UserAvatar } from "../settings/sections/Profile";

/** The Settings shortcut as written on this OS ("⌘," or "Ctrl,"). */
const SETTINGS_KEYS = modLabel + ",";

/** Nexum's repository: the docs (README) and the issue tracker. */
const REPO = "https://github.com/lgiucleab/Nexum";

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
  const { t, i18n } = useTranslation();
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
  const language = i18n.language.startsWith("es") ? "es" : "en";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("profileMenu.open")}
          className="mx-2 my-2 flex w-[calc(100%-16px)] items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-default data-[state=open]:bg-default aria-expanded:bg-default"
        >
          <UserAvatar profile={profile} className="size-7 flex-none" />
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{name}</span>
          <ChevronsUpDownIcon aria-hidden size={14} className="flex-none text-faint" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        className="w-[260px]"
        // GitHub links (docs and issues) as one HeroUI button group under the list.
        footer={
          <div className="border-t border-separator p-1.5">
            {/* min-w-0 + truncate: the two halves share the menu's width, never wider. */}
            <ButtonGroup size="sm" variant="tertiary" fullWidth className="w-full">
              <HeroButton
                className="min-w-0 flex-auto gap-1.5 px-2 text-[13px] [&_svg]:size-3.5 [&_svg]:flex-none"
                onPress={() => void openLink(`${REPO}#readme`)}
              >
                <BookOpenIcon aria-hidden />
                <span className="truncate">{t("profileMenu.docs")}</span>
              </HeroButton>
              <HeroButton
                className="min-w-0 flex-auto gap-1.5 px-2 text-[13px] [&_svg]:size-3.5 [&_svg]:flex-none"
                onPress={() => void openLink(`${REPO}/issues/new`)}
              >
                <BugIcon aria-hidden />
                <span className="truncate">{t("profileMenu.reportProblem")}</span>
              </HeroButton>
            </ButtonGroup>
          </div>
        }
      >
        {profile?.email && (
          <DropdownMenuLabel className="truncate">{profile.email}</DropdownMenuLabel>
        )}
        {signedIn && (
          <DropdownMenuItem onSelect={() => usePro.getState().show()}>
            <SparklesIcon aria-hidden />
            {isPro ? t("profileMenu.pro") : t("profileMenu.upgrade")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => show()}>
          <SettingsIcon aria-hidden />
          {t("settings.title")}
          <DropdownMenuShortcut>{SETTINGS_KEYS}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => show("profile")}>
          <UserIcon aria-hidden />
          {t("settings.sections.profile")}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <GlobeIcon aria-hidden />
            {t("settings.sections.language")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {(["en", "es"] as const).map((lng) => (
              <DropdownMenuItem key={lng} onSelect={() => setLanguage(lng)}>
                {t(`settings.${lng}`)}
                {language === lng && <CheckIcon aria-hidden className="ml-auto" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onSelect={() => void openLink(`${REPO}/releases`)}>
          <DownloadIcon aria-hidden />
          {t("profileMenu.releaseNotes")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void openLink(`${REPO}/issues/new?title=Feedback%3A%20`)}>
          <MessageCircleIcon aria-hidden />
          {t("profileMenu.feedback")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => show("limits")}>
          <GaugeIcon aria-hidden />
          {t("settings.sections.limits")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => show("plugins")}>
          <PuzzleIcon aria-hidden />
          {t("settings.sections.plugins")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => show("phone")}>
          <SmartphoneIcon aria-hidden />
          {t("profileMenu.phoneApp")}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <EllipsisIcon aria-hidden />
            {t("profileMenu.more")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem onSelect={() => show("accounts")}>
              <UsersIcon aria-hidden />
              {t("settings.sections.accounts")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => useSetup.getState().show()}>
              <LaptopIcon aria-hidden />
              {t("profileMenu.setUpDevice")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => show("sync")}>
              <RefreshCwIcon aria-hidden />
              {t("settings.sections.sync")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => show("updates")}>
              <DownloadIcon aria-hidden />
              {t("settings.sections.updates")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => show("about")}>
              <InfoIcon aria-hidden />
              {t("settings.sections.about")}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {signedIn && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void useSync.getState().signOut()}>
              <LogOutIcon aria-hidden />
              {t("profileMenu.logOut")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
