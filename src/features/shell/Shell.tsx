/**
 * The main window: sidebar, the main area with the error bar above whatever
 * `main` shows, and the right panel (hidden on the review screen, which has
 * its own diff). There is no title strip: the sidebar's top row drags the
 * window and leaves room for the macOS traffic lights. At phone width the
 * sidebar moves into a drawer opened from a small strip with a menu button.
 * The sync and device-approval dialogs live here, outside the drawer, so
 * they open at every width.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogSheetContent, DialogTitle } from "../../components/ui/dialog";
import { useBreakpoint } from "../../lib/breakpoint";
import { RightPanel } from "../changes/RightPanel";
import { useGitRefresh } from "../changes/useGitRefresh";
import { focusedContent, useApp } from "../../stores/app";
import { useSidebarShortcut } from "../sidebar/SidebarToggle";
import { useSettings } from "../../stores/settings";
import { Sidebar } from "../sidebar/Sidebar";
import { ApproveDevice } from "../sync/ApproveDevice";
import { SyncDialog } from "../sync/SyncSettings";
import { UpgradeDialog } from "../pro/UpgradeDialog";
import { ErrorBar } from "./ErrorBar";
import { Titlebar } from "./Titlebar";
import { WindowButtons } from "./WindowButtons";
import { UpdateBanner } from "../updates/UpdateBanner";
import { useUpdates } from "../updates/store";

/** The window layout around `main`. */
export function Shell({ main }: { main: ReactNode }) {
  const { t } = useTranslation();
  useGitRefresh();
  // Update by itself shortly after launch, once startup work has settled; a window
  // left open for days looks again every 6 hours and offers the banner.
  useEffect(() => {
    const id = setTimeout(() => void useUpdates.getState().autoUpdate(), 10_000);
    const again = setInterval(() => void useUpdates.getState().checkNow(false), 6 * 60 * 60 * 1000);
    return () => {
      clearTimeout(id);
      clearInterval(again);
    };
  }, []);
  const phone = useBreakpoint() === "phone";
  const [drawer, setDrawer] = useState(false);
  useSidebarShortcut();
  // Leaving phone width closes the drawer, so it does not reopen when the window narrows again.
  if (!phone && drawer) setDrawer(false);
  // Picking something in the drawer (a session, a screen, Settings) closes it to show the result.
  useEffect(() => {
    const close = () => setDrawer(false);
    const offApp = useApp.subscribe((s, p) => {
      if (focusedContent(s) !== focusedContent(p) || s.screen !== p.screen) close();
    });
    // Settings is a window over everything, so it closes the drawer when it opens.
    const offSettings = useSettings.subscribe((s, p) => {
      if (s.open !== p.open) close();
    });
    return () => {
      offApp();
      offSettings();
    };
  }, []);
  const work = useApp((s) => s.screen === "work");
  return (
    <div className="flex h-full flex-col">
      {phone && <Titlebar onMenu={() => setDrawer(true)} />}
      {!phone && <WindowButtons work={work} />}
      <div className="flex min-h-0 flex-1">
        {phone ? (
          <Dialog open={drawer} onOpenChange={setDrawer}>
            <DialogSheetContent aria-describedby={undefined}>
              <DialogTitle className="sr-only">{t("shell.navigation")}</DialogTitle>
              <Sidebar />
            </DialogSheetContent>
          </Dialog>
        ) : (
          <Sidebar />
        )}
        <main className="relative flex min-w-0 flex-1 flex-col">
          {/* Notices float below the 46px header row: in flow they would push
              each screen's header down while the window buttons stay pinned. */}
          <div
            data-notices
            className="pointer-events-none absolute inset-x-0 top-[52px] z-30 flex flex-col items-center gap-2 px-4 [&>*]:pointer-events-auto"
          >
            <ErrorBar />
            <UpdateBanner />
          </div>
          {main}
        </main>
        {/* Beside the main area it would leave ~75px at phone width. */}
        {work && !phone && <RightPanel />}
      </div>
      <SyncDialog />
      <UpgradeDialog />
      <ApproveDevice />
    </div>
  );
}
