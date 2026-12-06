/**
 * Root component: loads the store once, then shows the window, or the
 * startup error when the backend could not open its database.
 */
import { useEffect } from "react";
import { TooltipProvider } from "./components/ui/tooltip";
import { PaneGrid } from "./features/panes/PaneGrid";
import { Shell } from "./features/shell/Shell";
import { StartupError } from "./features/shell/StartupError";
import { useApp } from "./stores/app";

/** Top-level application component. */
export default function App() {
  const ready = useApp((s) => s.ready);
  const load = useApp((s) => s.load);
  useEffect(() => void load(), [load]);
  if (ready === "loading") return null;
  if (ready !== "ok") return <StartupError error={ready} />;
  return (
    <TooltipProvider>
      <Shell main={<PaneGrid />} />
    </TooltipProvider>
  );
}
