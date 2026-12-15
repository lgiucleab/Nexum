/**
 * The main area: the active project's panes in a 1, 2 or 2×2 grid (one
 * stacked column at phone width), separated by 1px lines, with the compare bar under them while a compare
 * is open. Shows the add-project hint before any project. With the sidebar
 * hidden and no full chat header on screen (several panes, an empty pane, a
 * terminal), a slim top row holds the sidebar and panes buttons and drags the
 * window.
 */
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/cn";
import { useBreakpoint } from "../../lib/breakpoint";
import { isMac } from "../../lib/platform";
import { activeLayout, compareOpen, findSession, useApp } from "../../stores/app";
import { useSidebar } from "../../stores/sidebar";
import { SidebarToggle } from "../sidebar/SidebarToggle";
import { LayoutSwitch } from "./LayoutSwitch";
import { Empty } from "../chat/ChatView";
import { CompareBar } from "../compare/CompareBar";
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
  // The phone layout has its own title strip and never collapses the sidebar.
  const phone = useBreakpoint() === "phone";
  const collapsed = useSidebar((s) => s.collapsed) && !phone;
  // Only one pane showing a chat or draft has ChatHeader, which carries the buttons itself.
  const chatHeader = useApp((s) => {
    const l = activeLayout(s);
    const c = l.panes[0];
    return (
      l.kind === "single" &&
      (c?.kind === "draft" || (c?.kind === "session" && !!findSession(s, c.id)))
    );
  });
  if (!hasProjects)
    return (
      <Empty
        text={t("chat.emptyNoProjects")}
        action={{ label: t("sidebar.addProject"), run: () => void addProject() }}
      />
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {collapsed && !chatHeader && (
        <div
          data-tauri-drag-region
          className={cn(
            "flex h-10 flex-none items-center gap-0.5 border-b border-border px-2",
            isMac && "pl-[84px]",
          )}
        >
          <SidebarToggle show />
          <LayoutSwitch />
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
