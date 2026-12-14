/**
 * Root component: loads the store once, then shows the window, or the
 * startup error when the backend could not open its database. The pane grid
 * stays mounted behind the plugins screen so live sessions and terminals keep
 * their state. The Settings page, when open, takes the main area too; each
 * screen blurs in as it opens. A configured build that is signed out shows
 * only the sign-in screen; nothing shows until the first sync status is read.
 */
import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { TooltipProvider } from "./components/ui/tooltip";
import { SetupDevice } from "./features/accounts/SetupDevice";
import { PaneGrid } from "./features/panes/PaneGrid";
import { Shell } from "./features/shell/Shell";
import { StartupError } from "./features/shell/StartupError";
import { cn } from "./lib/cn";
import { useQueueRunner } from "./features/queue/useQueueRunner";
import { watchAddresses } from "./features/browser/addresses";
import { useApp } from "./stores/app";
import { useSync } from "./stores/sync";
import { useSettings } from "./stores/settings";
import { BlurFade } from "./components/ui/blur-fade";
import { SignInScreen } from "./features/signin/SignInScreen";

// Screens opened now and then load the first time they are shown, so a start
// only reads the code for the chats.
const PluginsScreen = lazy(() =>
  import("./features/market/PluginsScreen").then((m) => ({ default: m.PluginsScreen })),
);
const LimitsScreen = lazy(() =>
  import("./features/limits/LimitsScreen").then((m) => ({ default: m.LimitsScreen })),
);
const ReviewScreen = lazy(() =>
  import("./features/review/ReviewScreen").then((m) => ({ default: m.ReviewScreen })),
);
const SettingsPage = lazy(() =>
  import("./features/settings/SettingsPage").then((m) => ({ default: m.SettingsPage })),
);

/** Top-level application component. */
export default function App() {
  const ready = useApp((s) => s.ready);
  const load = useApp((s) => s.load);
  const appScreen = useApp((s) => s.screen);
  const settings = useSettings((s) => s.open);
  const checked = useSync((s) => s.checked);
  // Decided locally (no server call), so an offline start still opens the app.
  const signInGate = useSync((s) => !!s.status?.configured && !s.status.signedIn);
  useEffect(() => void load(), [load]);
  // Dev-server addresses are collected from the start, so the Browser has them when opened.
  useEffect(() => watchAddresses(), []);
  // Sync events and polling run once the backend is up.
  useEffect(() => (ready === "ok" ? useSync.getState().init() : undefined), [ready]);
  // Queued prompts wait while the app itself isn't shown.
  useQueueRunner(ready === "ok" && checked && !signInGate);
  if (ready === "loading") return null;
  if (ready !== "ok") return <StartupError error={ready} />;
  // A failed first status read leaves `checked` set and the status null: the app shows.
  if (!checked) return null;
  if (signInGate) return <SignInScreen />;
  // The Settings page covers whichever screen was up.
  const screen = settings ? "settings" : appScreen;
  /** A screen that blurs in as it opens. */
  const fade = (node: ReactNode) => (
    <BlurFade key={screen} className="flex min-h-0 flex-1 flex-col">
      <Suspense fallback={null}>{node}</Suspense>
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
