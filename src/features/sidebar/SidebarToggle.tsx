/**
 * The button that hides or shows the sessions sidebar (⌘B / Ctrl+B), and the
 * hook that listens for the shortcut. The buttons are hidden at phone width,
 * where the sidebar is the drawer.
 */
import { PanelLeftIcon } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Tip } from "../../components/ui/tooltip";
import { modHeld, modLabel } from "../../lib/platform";
import { useSidebar } from "../../stores/sidebar";

/** The sidebar button; its wording follows whether the sidebar is shown. */
export function SidebarToggle() {
  const { t } = useTranslation();
  const toggle = useSidebar((s) => s.toggle);
  const collapsed = useSidebar((s) => s.collapsed);
  const label = t(collapsed ? "sidebar.show" : "sidebar.hide");
  return (
    <Tip label={`${label} (${modLabel}B)`}>
      <button
        type="button"
        aria-label={label}
        onClick={toggle}
        className="grid h-7 w-7 flex-none place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground max-sm:hidden"
      >
        <PanelLeftIcon aria-hidden size={16} />
      </button>
    </Tip>
  );
}

/** Toggles the sidebar on ⌘B / Ctrl+B, unless focus is in a terminal (it uses the key). */
export function useSidebarShortcut() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // ⇧⌘B (Ctrl+Shift+B) belongs to the right panel's Browser.
      if (!modHeld(e) || e.shiftKey || e.key.toLowerCase() !== "b") return;
      if ((e.target as Element | null)?.closest?.(".xterm")) return;
      e.preventDefault();
      useSidebar.getState().toggle();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}
