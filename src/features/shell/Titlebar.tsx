/**
 * The macOS title strip: the window is drawn under an overlay title bar, so
 * this 40px band leaves room for the traffic lights and lets the user drag
 * the window. Windows and Linux keep their native title bar instead.
 */
import { useTranslation } from "react-i18next";

/** The draggable strip with the app name. */
export function Titlebar() {
  const { t } = useTranslation();
  return (
    <header
      data-tauri-drag-region
      className="flex h-10 flex-none items-center border-b border-line pl-[86px] text-dim"
    >
      <span data-tauri-drag-region>{t("app.title")}</span>
    </header>
  );
}
