/**
 * The sidebar and right-panel buttons, pinned to the window's top corners so
 * they never move when either side opens or closes (as in Claude's desktop
 * app). The bars under them (sidebar top row, chat header, panel tabs, pane
 * strip) are 46px tall and leave room for them. Hidden at phone width.
 */
import { cn } from "../../lib/cn";
import { isMac } from "../../lib/platform";
import { PanelToggle } from "../changes/RightPanel";
import { SidebarToggle } from "../sidebar/SidebarToggle";

/** The two fixed buttons; `work` adds the right panel's (it belongs to the work screen). */
export function WindowButtons({ work }: { work: boolean }) {
  return (
    <>
      {/* On macOS it sits just right of the traffic lights. */}
      <div className={cn("fixed top-[9px] z-40 max-sm:hidden", isMac ? "left-[78px]" : "left-2")}>
        <SidebarToggle />
      </div>
      {work && (
        <div className="fixed top-[9px] right-2 z-40 max-sm:hidden">
          <PanelToggle />
        </div>
      )}
    </>
  );
}
