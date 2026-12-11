/**
 * The right panel beside the pane grid: tabs Agent · Changes · Files, and the
 * button that shows or hides it.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PanelIcon } from "../../components/icons";
import { cn } from "../../lib/cn";
import { useApp } from "../../stores/app";
import { AgentTab } from "./AgentTab";
import { ChangesTab } from "./ChangesTab";
import { FilesTab } from "./FilesTab";

const TABS = ["agent", "changes", "files"] as const;

/** The 300px panel; nothing while it is closed or no project is open. */
export function RightPanel() {
  const { t } = useTranslation();
  const open = useApp((s) => s.rightPanel && s.activeProject !== null);
  const [tab, setTab] = useState<(typeof TABS)[number]>("changes");
  if (!open) return null;
  return (
    <aside className="flex w-[300px] flex-none flex-col border-l border-border bg-card">
      <div role="tablist" className="flex gap-1 p-2.5">
        {TABS.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn(
              "rounded-md px-2.5 py-1",
              tab === k
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t(`changes.${k}`)}
          </button>
        ))}
      </div>
      {tab === "agent" ? <AgentTab /> : tab === "changes" ? <ChangesTab /> : <FilesTab />}
    </aside>
  );
}

/** Shows or hides the right panel; next to the layout switch. */
export function PanelToggle() {
  const { t } = useTranslation();
  const open = useApp((s) => s.rightPanel);
  const toggle = useApp((s) => s.toggleRightPanel);
  const hasProject = useApp((s) => s.activeProject !== null);
  if (!hasProject) return null;
  return (
    <button
      type="button"
      aria-label={t("changes.togglePanel")}
      aria-pressed={open}
      onClick={toggle}
      className={cn(
        "rounded-md p-1",
        open ? "text-primary" : "text-muted-foreground hover:text-foreground",
      )}
    >
      <PanelIcon />
    </button>
  );
}
