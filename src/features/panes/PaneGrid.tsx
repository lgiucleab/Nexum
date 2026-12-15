/**
 * The main area: the active project's panes in a 1, 2 or 2×2 grid (one
 * stacked column at phone width), separated by 1px lines, with the compare bar under them while a compare
 * is open. Shows the add-project hint before any project. With no full chat
 * header on screen (several panes, an empty pane, a terminal), a 46px top row
 * drags the window and sits under the fixed window buttons. Dropping a chat
 * on a pane splits the area (see `dropInto`).
 */
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/cn";
import { useBreakpoint } from "../../lib/breakpoint";
import { activeLayout, compareOpen, findSession, useApp } from "../../stores/app";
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
  // The phone layout has its own title strip.
  const phone = useBreakpoint() === "phone";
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
      {/* Without a chat header this row is the top bar: it drags the window and holds
          the fixed window buttons (WindowButtons). */}
      {!chatHeader && !phone && (
        <div data-tauri-drag-region className="h-[46px] flex-none border-b border-border" />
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
