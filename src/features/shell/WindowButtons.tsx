/**
 * The sidebar button, the Chat / CLI switch for the chat in focus, and the
 * right-panel button, pinned to the window's top corners so
 * they never move when either side opens or closes (as in Claude's desktop
 * app). The bars under them (sidebar top row, chat header, panel tabs, pane
 * strip) are 46px tall and leave room for them. Hidden at phone width.
 */
import { cn } from "../../lib/cn";
import { findSession, focusedContent, useApp } from "../../stores/app";
import { ViewSwitch } from "../panes/ViewSwitch";
import { isMac } from "../../lib/platform";
import { PanelToggle } from "../changes/RightPanel";
import { SidebarToggle } from "../sidebar/SidebarToggle";

/** The two fixed buttons; `work` adds the right panel's (it belongs to the work screen). */
export function WindowButtons({ work }: { work: boolean }) {
  return (
    <>
      {/* On macOS it sits just right of the traffic lights. */}
      <div
        className={cn(
          "fixed top-0 z-40 flex h-[46px] items-center gap-1.5 max-sm:hidden",
          isMac ? "left-[78px]" : "left-2",
        )}
      >
        <SidebarToggle />
        {work && <FocusedViewSwitch />}
      </div>
      {work && (
        <div className="fixed top-0 right-[calc(var(--wc)+0.5rem)] z-40 flex h-[46px] items-center max-sm:hidden">
          <PanelToggle />
        </div>
      )}
    </>
  );
}

/** Chat / CLI for the session in the focused pane; nothing for a draft, a terminal or another device's chat. */
function FocusedViewSwitch() {
  const content = useApp(focusedContent);
  const session = useApp((s) =>
    content?.kind === "session" ? findSession(s, content.id) : undefined,
  );
  if (content?.kind !== "session" || !session || session.originDevice) return null;
  return <ViewSwitch session={session} view={content.view} />;
}
