/**
 * The title strip. On macOS the window is drawn under an overlay title bar,
 * so this 40px band leaves room for the traffic lights and lets the user drag
 * the window; Windows and Linux keep their native title bar and show this
 * strip only at phone width, where it carries the menu button that opens the
 * sidebar drawer.
 */
import { MenuIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/cn";
import { isMac } from "../../lib/platform";
import { PanelToggle } from "../changes/RightPanel";
import { LayoutSwitch } from "../panes/LayoutSwitch";

/** The draggable strip with the app name and the layout switch; `onMenu` adds the drawer's menu button. */
export function Titlebar({ onMenu }: { onMenu?: () => void }) {
  const { t } = useTranslation();
  return (
    <header
      data-tauri-drag-region
      className={cn(
        "flex h-10 flex-none items-center gap-2 border-b border-border text-muted-foreground",
        isMac ? "pl-[86px]" : "pl-3",
      )}
    >
      {onMenu && (
        <button
          type="button"
          aria-label={t("shell.menu")}
          onClick={onMenu}
          className="grid h-7 w-7 place-items-center rounded-md hover:bg-muted hover:text-foreground"
        >
          <MenuIcon aria-hidden size={16} />
        </button>
      )}
      <span data-tauri-drag-region>{t("app.title")}</span>
      <div className="ml-auto flex items-center gap-2 pr-3">
        {/* Panes stack at phone width, so there is no layout to pick. */}
        {!onMenu && <LayoutSwitch />}
        <PanelToggle />
      </div>
    </header>
  );
}
