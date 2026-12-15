/**
 * Minimize, maximize and close, drawn by Nexum on Windows and Linux, where
 * the window has no system title bar (as in Claude's desktop app). Pinned to
 * the window's top-right corner over every screen; `--wc` in index.css is
 * their width, which the other top-right buttons stay clear of. macOS keeps
 * its own traffic lights, so nothing renders there.
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { MinusIcon, SquareIcon, XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/cn";
import { isMac } from "../../lib/platform";

/** Each button: 46px square, like the system's own. */
const button =
  "grid h-[46px] w-[46px] place-items-center text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted";

/** The three window buttons; nothing on macOS. */
export function WindowControls() {
  const { t } = useTranslation();
  if (isMac) return null;
  const win = getCurrentWindow();
  return (
    <div className="fixed top-0 right-0 z-[100] flex">
      <button
        type="button"
        aria-label={t("windowControls.minimize")}
        onClick={() => void win.minimize()}
        className={button}
      >
        <MinusIcon aria-hidden size={16} />
      </button>
      <button
        type="button"
        aria-label={t("windowControls.maximize")}
        onClick={() => void win.toggleMaximize()}
        className={button}
      >
        <SquareIcon aria-hidden size={13} />
      </button>
      <button
        type="button"
        aria-label={t("windowControls.close")}
        onClick={() => void win.close()}
        className={cn(button, "hover:bg-[#c42b1c] hover:text-white focus-visible:bg-[#c42b1c]")}
      >
        <XIcon aria-hidden size={16} />
      </button>
    </div>
  );
}
