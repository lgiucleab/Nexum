/**
 * A right panel Terminal tab: its own shell in the focused session's folder
 * (its worktree, else the project) or the active project's. The shell is a
 * registry terminal, so it keeps running while another tab is shown, and ends
 * when its tab closes.
 */
import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { panelTarget, targetKey, useApp } from "../../stores/app";
import { TerminalView } from "../terminals/TerminalView";

/** Tab `tabId`'s shell for whatever the panel follows. */
export function PanelTerminal({ tabId }: { tabId: string }) {
  const target = useApp(useShallow(panelTarget));
  const startPanelShell = useApp((s) => s.startPanelShell);
  const key = target && `${targetKey(target)}:${tabId}`;
  // Starting a live key does nothing, so this only opens a shell the first time.
  useEffect(() => {
    if (target) void startPanelShell(target, tabId);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!key) return null;
  return (
    <div className="min-h-0 flex-1">
      <TerminalView termKey={`panel:${key}`} />
    </div>
  );
}
