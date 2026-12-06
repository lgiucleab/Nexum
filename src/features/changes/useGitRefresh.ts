/**
 * Keeps git state fresh without a file watcher: on mount, when the window
 * gets focus, and every 10 seconds while the window is visible, it refreshes
 * the right panel's target (when the panel is open) and every project's
 * diff counts. Mounted once, in the shell.
 */
import { useEffect } from "react";
import { panelTarget, useApp } from "../../stores/app";

/** How often git state is re-read while the window is visible. */
const INTERVAL_MS = 10_000;

/** Refreshes git status and counts on focus and on a timer. */
export function useGitRefresh(): void {
  useEffect(() => {
    const refresh = () => {
      const s = useApp.getState();
      const target = s.rightPanel ? panelTarget(s) : null;
      if (target) void s.refreshGit(target);
      void s.refreshCounts();
    };
    refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, INTERVAL_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
}
