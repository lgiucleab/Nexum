/**
 * The main window: title strip (macOS), account rail, sidebar, and the main
 * area with the error bar above whatever `main` shows.
 */
import type { ReactNode } from "react";
import { isMac } from "../../lib/platform";
import { Rail } from "../accounts/Rail";
import { useGitRefresh } from "../changes/useGitRefresh";
import { Sidebar } from "../sidebar/Sidebar";
import { ErrorBar } from "./ErrorBar";
import { Titlebar } from "./Titlebar";

/** The window layout around `main`. */
export function Shell({ main }: { main: ReactNode }) {
  useGitRefresh();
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
      </div>
    </div>
  );
}
