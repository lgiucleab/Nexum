/**
 * The right panel's Terminal item: a shell in the focused session's folder
 * (its worktree, else the project) or the active project's. The shell is a
 * registry terminal, so it keeps running while another item is shown.
 */
import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { panelTarget, targetKey, useApp } from "../../stores/app";
import { TerminalView } from "../terminals/TerminalView";

/** The shell for whatever the panel follows. */
export function PanelTerminal() {
  const target = useApp(useShallow(panelTarget));
  const startPanelShell = useApp((s) => s.startPanelShell);
  const key = target && targetKey(target);
  // Starting a live key does nothing, so this only opens a shell the first time.
  useEffect(() => {
    if (target) void startPanelShell(target);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!key) return null;
  return (
    <div className="min-h-0 flex-1">
      <TerminalView termKey={`panel:${key}`} />
    </div>
  );
}
