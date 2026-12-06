/**
 * The main window: title strip (macOS), account rail, sidebar, the main
 * area with the error bar above whatever `main` shows, and the right panel
 * (hidden on the plugins screen, which has no project to show changes for).
 */
import type { ReactNode } from "react";
import { isMac } from "../../lib/platform";
import { Rail } from "../accounts/Rail";
import { RightPanel } from "../changes/RightPanel";
import { useGitRefresh } from "../changes/useGitRefresh";
import { useApp } from "../../stores/app";
import { Sidebar } from "../sidebar/Sidebar";
import { ErrorBar } from "./ErrorBar";
import { Titlebar } from "./Titlebar";

/** The window layout around `main`. */
export function Shell({ main }: { main: ReactNode }) {
  useGitRefresh();
  const plugins = useApp((s) => s.screen === "plugins");
  return (
    <div className="flex h-full flex-col">
      {isMac && <Titlebar />}
      <div className="flex min-h-0 flex-1">
        <Rail />
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col">
          <ErrorBar />
          {main}
        </main>
        {!plugins && <RightPanel />}
      </div>
    </div>
  );
}
