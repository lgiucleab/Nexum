/**
 * Root component: loads the store once, then shows the window, or the
 * startup error when the backend could not open its database. The pane grid
 * stays mounted behind the plugins screen so live sessions and terminals keep
 * their state.
 */
import { useEffect } from "react";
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

/** Top-level application component. */
export default function App() {
  const ready = useApp((s) => s.ready);
  const load = useApp((s) => s.load);
  const screen = useApp((s) => s.screen);
  useEffect(() => void load(), [load]);
  // Sync events and polling run once the backend is up.
  useEffect(() => (ready === "ok" ? useSync.getState().init() : undefined), [ready]);
  useQueueRunner(ready === "ok");
  if (ready === "loading") return null;
  if (ready !== "ok") return <StartupError error={ready} />;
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
            {screen === "plugins" && <PluginsScreen />}
            {screen === "limits" && <LimitsScreen />}
            {screen === "review" && <ReviewScreen />}
          </>
        }
      />
      <SetupDevice />
    </TooltipProvider>
  );
}
