/**
 * The Settings page, shown in the main area instead of the panes: a section
 * list with icons on the left (the active icon in the accent color) and the
 * chosen section on the right, which blurs in as it opens. At phone width
 * the list is its own screen: picking a section shows it alone, with a back
 * button to the list.
 */
import {
  BellIcon,
  ChevronLeftIcon,
  CodeIcon,
  DownloadIcon,
  GlobeIcon,
  InfoIcon,
  RefreshCwIcon,
  SmartphoneIcon,
  SunIcon,
  UserIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { BlurFade } from "@/components/ui/blur-fade";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useBreakpoint } from "../../lib/breakpoint";
import { cn } from "../../lib/cn";
import { SECTIONS, useSettings, type SectionId } from "../../stores/settings";
import { AboutSection } from "./sections/About";
import { AccountsSection } from "./sections/Accounts";
import { AppearanceSection } from "./sections/Appearance";
import { EditorSection } from "./sections/Editor";
import { LanguageSection } from "./sections/Language";
import { NotificationsSection } from "./sections/Notifications";
import { PhoneSection } from "./sections/Phone";
import { ProfileSection } from "./sections/Profile";
import { SyncSection } from "./sections/Sync";
import { UpdatesSection } from "./sections/Updates";

/** Each section's nav icon and body. */
const SECTION: Record<SectionId, { icon: LucideIcon; body: ComponentType }> = {
  profile: { icon: UserIcon, body: ProfileSection },
  appearance: { icon: SunIcon, body: AppearanceSection },
  editor: { icon: CodeIcon, body: EditorSection },
  language: { icon: GlobeIcon, body: LanguageSection },
  accounts: { icon: UsersIcon, body: AccountsSection },
  sync: { icon: RefreshCwIcon, body: SyncSection },
  phone: { icon: SmartphoneIcon, body: PhoneSection },
  notifications: { icon: BellIcon, body: NotificationsSection },
  updates: { icon: DownloadIcon, body: UpdatesSection },
  about: { icon: InfoIcon, body: AboutSection },
};

/** The page. */
export function SettingsPage() {
  const { t } = useTranslation();
  const section = useSettings((s) => s.section);
  const show = useSettings((s) => s.show);
  const Body = SECTION[section].body;
  const phone = useBreakpoint() === "phone";
  // Phone width only: whether a section was picked (shown alone) or the list is showing.
  const [picked, setPicked] = useState(false);
  const listOnly = phone && !picked;
  const bodyOnly = phone && picked;
  return (
    <Tabs
      orientation="vertical"
      value={section}
      onValueChange={(v) => show(v as SectionId)}
      className="min-h-0 flex-1 gap-0"
    >
      {!bodyOnly && (
        <TabsList
          variant="line"
          aria-label={t("settings.title")}
          className={cn(
            "w-[190px] flex-none items-stretch justify-start gap-0.5 rounded-none border-r border-border px-1.5 py-3",
            listOnly && "w-full border-r-0",
          )}
        >
          {SECTIONS.map((id) => {
            const Icon = SECTION[id].icon;
            return (
              <TabsTrigger
                key={id}
                value={id}
                // Radix selects on mouse down; on a phone the click (or Enter) also opens the section.
                onClick={() => {
                  if (!phone) return;
                  show(id);
                  setPicked(true);
                }}
                className={cn(
                  "h-auto flex-none gap-2 px-2.5 py-1 text-[13px] font-normal after:hidden data-[state=active]:bg-muted",
                  listOnly && "py-2.5 text-[14px] data-[state=active]:bg-transparent",
                )}
              >
                <Icon
                  aria-hidden
                  size={15}
                  className={cn("size-[15px]", id === section && "text-primary")}
                />
                {t(`settings.sections.${id}`)}
              </TabsTrigger>
            );
          })}
        </TabsList>
      )}
      {!listOnly && (
        <TabsContent value={section} className="min-h-0 overflow-auto">
          {/* Keyed by section so each one blurs in as it opens. */}
          <BlurFade
            key={section}
            className={cn("flex max-w-[720px] flex-col gap-3 px-7 py-[22px]", phone && "p-4")}
          >
            <h2 className="flex items-center gap-1 text-[12px] text-faint">
              {bodyOnly && (
                <button
                  type="button"
                  aria-label={t("settings.back")}
                  onClick={() => setPicked(false)}
                  className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <ChevronLeftIcon aria-hidden size={15} />
                </button>
              )}
              {t(`settings.sections.${section}`)}
            </h2>
            <Body />
          </BlurFade>
        </TabsContent>
      )}
    </Tabs>
  );
}
