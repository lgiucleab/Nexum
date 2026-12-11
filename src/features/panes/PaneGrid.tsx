/**
 * The main area: the active project's panes in a 1, 2 or 2×2 grid (one
 * stacked column at phone width), separated by 1px lines, with the compare bar under them while a compare
 * is open. Shows the add-project hint before any project.
 */
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/cn";
import { isMac } from "../../lib/platform";
import { activeLayout, compareOpen, useApp } from "../../stores/app";
import { Empty } from "../chat/ChatView";
import { CompareBar } from "../compare/CompareBar";
import { PanelToggle } from "../changes/RightPanel";
import { LayoutSwitch } from "./LayoutSwitch";
import { Pane } from "./Pane";

const COLUMNS = {
  single: "grid-cols-1",
  two: "grid-cols-2",
  three: "grid-cols-3",
  grid: "grid-cols-2 grid-rows-2",
};

/** The pane grid. */
export function PaneGrid() {
  const { t } = useTranslation();
  const hasProjects = useApp((s) => s.projects.length > 0);
  const addProject = useApp((s) => s.addProject);
  const layout = useApp(activeLayout);
  const comparing = useApp(compareOpen);
  if (!hasProjects)
    return (
      <Empty
        text={t("chat.emptyNoProjects")}
        action={{ label: t("sidebar.addProject"), run: () => void addProject() }}
      />
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* No title strip outside macOS, so the switch gets its own bar (the strip shows at phone width). */}
      {!isMac && (
        <div className="flex h-8 flex-none items-center justify-end gap-2 border-b border-border px-2 max-sm:hidden">
          <LayoutSwitch />
          <PanelToggle />
        </div>
      )}
      <div
        className={cn(
          "grid min-h-0 flex-1 gap-px bg-border",
          COLUMNS[layout.kind],
          // Phone width: the panes stack in one column, each an equal share of the height.
          "max-sm:auto-rows-fr max-sm:grid-cols-1 max-sm:grid-rows-none",
        )}
      >
        {layout.panes.map((content, i) => (
          <Pane
            key={i}
            index={i}
            content={content}
            focused={i === layout.focus}
            single={layout.kind === "single"}
          />
        ))}
      </div>
      {comparing && <CompareBar />}
    </div>
  );
}
