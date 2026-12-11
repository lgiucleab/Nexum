/**
 * The main window: title strip (macOS), account rail, sidebar, the main
 * area with the error bar above whatever `main` shows, and the right panel
 * (hidden on the plugins and limits screens and on Settings, which have no
 * project to show changes for).
 */
import { useEffect, type ReactNode } from "react";
import { isMac } from "../../lib/platform";
import { Rail } from "../accounts/Rail";
import { RightPanel } from "../changes/RightPanel";
import { useGitRefresh } from "../changes/useGitRefresh";
import { useApp } from "../../stores/app";
import { useSettings } from "../../stores/settings";
import { Sidebar } from "../sidebar/Sidebar";
import { ErrorBar } from "./ErrorBar";
import { Titlebar } from "./Titlebar";
import { UpdateBanner } from "../updates/UpdateBanner";
import { useUpdates } from "../updates/store";

/** The window layout around `main`. */
export function Shell({ main }: { main: ReactNode }) {
  useGitRefresh();
  // Look for a new version shortly after launch, once startup work has settled.
  useEffect(() => {
    const id = setTimeout(() => void useUpdates.getState().checkNow(false), 10_000);
    return () => clearTimeout(id);
  }, []);
  const onWork = useApp((s) => s.screen === "work");
  const settingsOpen = useSettings((s) => s.open);
  const work = onWork && !settingsOpen;
  return (
    <div className="flex h-full flex-col">
      {isMac && <Titlebar />}
      <div className="flex min-h-0 flex-1">
        <Rail />
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col">
          <ErrorBar />
          <UpdateBanner />
          {main}
        </main>
        {work && <RightPanel />}
      </div>
    </div>
  );
}
