/**
 * The Settings window: a large dialog over the app with a search box and the
 * section list on the left (grouped, on a darker strip, as in Claude's
 * settings) and the chosen section on the right, shown at once. ✕ or Esc
 * closes it. At phone width it fills the screen and the list is its own
 * view: picking a section shows it alone, with a back button to the list.
 */
import {
  BellIcon,
  ChevronLeftIcon,
  CodeIcon,
  DownloadIcon,
  GaugeIcon,
  GlobeIcon,
  InfoIcon,
  PuzzleIcon,
  RefreshCwIcon,
  SearchIcon,
  SmartphoneIcon,
  SunIcon,
  UserIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { lazy, Suspense, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useBreakpoint } from "../../lib/breakpoint";
import { cn } from "../../lib/cn";
import { SECTION_GROUPS, useSettings, type SectionId } from "../../stores/settings";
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

// The two big screens load the first time their section opens.
const LimitsScreen = lazy(() =>
  import("../limits/LimitsScreen").then((m) => ({ default: m.LimitsScreen })),
);
const PluginsScreen = lazy(() =>
  import("../market/PluginsScreen").then((m) => ({ default: m.PluginsScreen })),
);

/** Each section's nav icon and body. */
const SECTION: Record<SectionId, { icon: LucideIcon; body: ComponentType }> = {
  profile: { icon: UserIcon, body: ProfileSection },
  accounts: { icon: UsersIcon, body: AccountsSection },
  limits: { icon: GaugeIcon, body: LimitsScreen },
  appearance: { icon: SunIcon, body: AppearanceSection },
  editor: { icon: CodeIcon, body: EditorSection },
  language: { icon: GlobeIcon, body: LanguageSection },
  notifications: { icon: BellIcon, body: NotificationsSection },
  plugins: { icon: PuzzleIcon, body: PluginsScreen },
  sync: { icon: RefreshCwIcon, body: SyncSection },
  phone: { icon: SmartphoneIcon, body: PhoneSection },
  updates: { icon: DownloadIcon, body: UpdatesSection },
  about: { icon: InfoIcon, body: AboutSection },
};

/** Limits and Plugins are whole screens: they get the section's full width. */
const WIDE: SectionId[] = ["limits", "plugins"];

/** The window; renders nothing while closed. */
export function SettingsWindow() {
  const { t } = useTranslation();
  const open = useSettings((s) => s.open);
  const section = useSettings((s) => s.section);
  const show = useSettings((s) => s.show);
  const close = useSettings((s) => s.close);
  const [query, setQuery] = useState("");
  const phone = useBreakpoint() === "phone";
  // Phone width only: whether a section was picked (shown alone) or the list is showing.
  const [picked, setPicked] = useState(false);
  const listOnly = phone && !picked;
  const bodyOnly = phone && picked;
  const q = query.trim().toLowerCase();
  const groups = SECTION_GROUPS.map((g) =>
    g.filter((id) => t(`settings.sections.${id}`).toLowerCase().includes(q)),
  ).filter((g) => g.length > 0);
  const Body = SECTION[section].body;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent
        aria-describedby={undefined}
        className={cn(
          // Claude's Settings colours: the panel on #1f1f1f, the section list on the main background.
          "settings-panel w-[1040px] max-w-[94vw] bg-panel p-0",
          phone && "h-full max-h-none w-full max-w-none rounded-none border-0",
        )}
      >
        <DialogTitle className="mb-0 border-b border-border px-5 py-3.5 text-[16px] font-medium">
          {t("settings.title")}
        </DialogTitle>
        <div className={cn("flex h-[min(720px,82vh)]", phone && "h-[calc(100dvh-52px)]")}>
          {!bodyOnly && (
            <nav
              aria-label={t("settings.title")}
              className={cn(
                "flex w-[220px] flex-none flex-col gap-0.5 overflow-y-auto border-r border-border bg-background p-2.5",
                listOnly && "w-full border-r-0",
              )}
            >
              <label className="mb-1.5 flex items-center gap-2 rounded-md bg-surface-secondary px-2.5 py-1.5 text-faint">
                <SearchIcon aria-hidden size={14} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("settings.search")}
                  aria-label={t("settings.search")}
                  className="min-w-0 flex-1 bg-transparent text-[14px] text-foreground outline-none placeholder:text-faint"
                />
              </label>
              {groups.map((group, i) => (
                <div
                  key={group[0]}
                  className={cn(
                    "flex flex-col gap-0.5",
                    i > 0 && "mt-1 border-t border-border pt-1.5",
                  )}
                >
                  {group.map((id) => {
                    const Icon = SECTION[id].icon;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-current={id === section ? "page" : undefined}
                        onClick={() => {
                          show(id);
                          setPicked(true);
                        }}
                        className={cn(
                          "flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[14px] text-foreground hover:bg-default/60",
                          id === section && !listOnly && "bg-default text-foreground",
                          listOnly && "py-2.5 text-[15px]",
                        )}
                      >
                        <Icon
                          aria-hidden
                          size={16}
                          className={cn(
                            "flex-none",
                            id === section ? "text-primary" : "text-muted",
                          )}
                        />
                        {t(`settings.sections.${id}`)}
                      </button>
                    );
                  })}
                </div>
              ))}
              {groups.length === 0 && (
                <p className="px-2.5 py-2 text-[13.5px] text-faint">{t("settings.noMatch")}</p>
              )}
            </nav>
          )}
          {!listOnly && (
            <div className="min-w-0 flex-1 overflow-auto">
              {/* Keyed by section so each opens scrolled to the top; shown at once. */}
              <div
                key={section}
                className={cn(
                  "flex flex-col gap-2 px-7 py-[22px]",
                  !WIDE.includes(section) && "max-w-[720px]",
                  WIDE.includes(section) && "min-h-full p-0",
                  phone && "p-4",
                )}
              >
                {(!WIDE.includes(section) || bodyOnly) && (
                  <h2 className="flex items-center gap-1 text-[15px] font-semibold">
                    {bodyOnly && (
                      <button
                        type="button"
                        aria-label={t("settings.back")}
                        onClick={() => setPicked(false)}
                        className="grid h-6 w-6 place-items-center rounded-md text-muted hover:bg-default hover:text-foreground"
                      >
                        <ChevronLeftIcon aria-hidden size={15} />
                      </button>
                    )}
                    {t(`settings.sections.${section}`)}
                  </h2>
                )}
                <Suspense fallback={null}>
                  <Body />
                </Suspense>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
