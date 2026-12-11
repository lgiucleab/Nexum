/**
 * The macOS title strip: the window is drawn under an overlay title bar, so
 * this 40px band leaves room for the traffic lights and lets the user drag
 * the window. Windows and Linux keep their native title bar instead.
 */
import { useTranslation } from "react-i18next";
import { PanelToggle } from "../changes/RightPanel";
import { LayoutSwitch } from "../panes/LayoutSwitch";

/** The draggable strip with the app name and the layout switch. */
export function Titlebar() {
  const { t } = useTranslation();
  return (
    <header
      data-tauri-drag-region
      className="flex h-10 flex-none items-center border-b border-border pl-[86px] text-muted-foreground"
    >
      <span data-tauri-drag-region>{t("app.title")}</span>
      <div className="ml-auto flex items-center gap-2 pr-3">
        <LayoutSwitch />
        <PanelToggle />
      </div>
    </header>
  );
}
