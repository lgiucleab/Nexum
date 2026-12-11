/**
 * The main window: title strip (macOS, and every OS at phone width), account
 * rail, sidebar, the main area with the error bar above whatever `main`
 * shows, and the right panel (hidden on the plugins and limits screens and
 * on Settings, which have no project to show changes for). At phone width
 * the rail and sidebar move into a drawer opened from the title strip. The
 * sync and device-approval dialogs live here, outside the drawer, so they
 * open at every width.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogSheetContent, DialogTitle } from "../../components/ui/dialog";
import { useBreakpoint } from "../../lib/breakpoint";
import { isMac } from "../../lib/platform";
import { Rail } from "../accounts/Rail";
import { RightPanel } from "../changes/RightPanel";
import { useGitRefresh } from "../changes/useGitRefresh";
import { focusedContent, useApp } from "../../stores/app";
import { useSidebarShortcut } from "../sidebar/SidebarToggle";
import { useSettings } from "../../stores/settings";
import { Sidebar } from "../sidebar/Sidebar";
import { ApproveDevice } from "../sync/ApproveDevice";
import { SyncDialog } from "../sync/SyncSettings";
import { ErrorBar } from "./ErrorBar";
import { Titlebar } from "./Titlebar";
import { UpdateBanner } from "../updates/UpdateBanner";
import { useUpdates } from "../updates/store";

/** The window layout around `main`. */
export function Shell({ main }: { main: ReactNode }) {
  const { t } = useTranslation();
  useGitRefresh();
  // Look for a new version shortly after launch, once startup work has settled.
  useEffect(() => {
    const id = setTimeout(() => void useUpdates.getState().checkNow(false), 10_000);
    return () => clearTimeout(id);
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
    const offSettings = useSettings.subscribe((s, p) => {
      if (s.open !== p.open) close();
    });
    return () => {
      offApp();
      offSettings();
    };
  }, []);
  const onWork = useApp((s) => s.screen === "work");
  const settingsOpen = useSettings((s) => s.open);
  const work = onWork && !settingsOpen;
  return (
    <div className="flex h-full flex-col">
      {(isMac || phone) && <Titlebar onMenu={phone ? () => setDrawer(true) : undefined} />}
      <div className="flex min-h-0 flex-1">
        {phone ? (
          <Dialog open={drawer} onOpenChange={setDrawer}>
            <DialogSheetContent aria-describedby={undefined}>
              <DialogTitle className="sr-only">{t("shell.navigation")}</DialogTitle>
              <Rail />
              <Sidebar />
            </DialogSheetContent>
          </Dialog>
        ) : (
          <>
            <Rail />
            <Sidebar />
          </>
        )}
        <main className="flex min-w-0 flex-1 flex-col">
          <ErrorBar />
          <UpdateBanner />
          {main}
        </main>
        {/* Beside the main area it would leave ~75px at phone width. */}
        {work && !phone && <RightPanel />}
      </div>
      <SyncDialog />
      <ApproveDevice />
    </div>
  );
}
