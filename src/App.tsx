/**
 * Root component: loads the store once, then shows the window, or the
 * startup error when the backend could not open its database. The pane grid
 * stays mounted behind the plugins screen so live sessions and terminals keep
 * their state. The Settings page, when open, takes the main area too; each
 * screen blurs in as it opens.
 */
import { useEffect, type ReactNode } from "react";
import { TooltipProvider } from "./components/ui/tooltip";
import { SetupDevice } from "./features/accounts/SetupDevice";
import { PluginsScreen } from "./features/market/PluginsScreen";
import { PaneGrid } from "./features/panes/PaneGrid";
import { Shell } from "./features/shell/Shell";
import { StartupError } from "./features/shell/StartupError";
import { cn } from "./lib/cn";
import { LimitsScreen } from "./features/limits/LimitsScreen";
import { ReviewScreen } from "./features/review/ReviewScreen";
import { useQueueRunner } from "./features/queue/useQueueRunner";
import { useApp } from "./stores/app";
import { useSync } from "./stores/sync";
import { useSettings } from "./stores/settings";
import { BlurFade } from "./components/ui/blur-fade";
import { SettingsPage } from "./features/settings/SettingsPage";

/** Top-level application component. */
export default function App() {
  const ready = useApp((s) => s.ready);
  const load = useApp((s) => s.load);
  const appScreen = useApp((s) => s.screen);
  const settings = useSettings((s) => s.open);
  useEffect(() => void load(), [load]);
  // Sync events and polling run once the backend is up.
  useEffect(() => (ready === "ok" ? useSync.getState().init() : undefined), [ready]);
  useQueueRunner(ready === "ok");
  if (ready === "loading") return null;
  if (ready !== "ok") return <StartupError error={ready} />;
  // The Settings page covers whichever screen was up.
  const screen = settings ? "settings" : appScreen;
  /** A screen that blurs in as it opens. */
  const fade = (node: ReactNode) => (
    <BlurFade key={screen} className="flex min-h-0 flex-1 flex-col">
      {node}
    </BlurFade>
  );
  return (
    <TooltipProvider>
      <Shell
        main={
          <>
            <div
              data-testid="pane-grid"
              className={cn("flex min-h-0 flex-1 flex-col", screen !== "work" && "hidden")}
            >
              <PaneGrid />
            </div>
            {screen === "plugins" && fade(<PluginsScreen />)}
            {screen === "limits" && fade(<LimitsScreen />)}
            {screen === "review" && fade(<ReviewScreen />)}
            {screen === "settings" && fade(<SettingsPage />)}
          </>
        }
      />
      <SetupDevice />
    </TooltipProvider>
  );
}
