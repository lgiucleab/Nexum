/**
 * The `1 · 2 · 3 · 2×2` layout switch for the active project. It sits in the
 * macOS title strip, or in the bar above the grid on Windows and Linux.
 */
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/cn";
import { activeLayout, useApp } from "../../stores/app";
import type { LayoutKind } from "../../stores/layout";

const KINDS: LayoutKind[] = ["single", "two", "three", "grid"];

/** Four segmented buttons; nothing when no project is open. */
export function LayoutSwitch() {
  const { t } = useTranslation();
  const hasProject = useApp((s) => s.activeProject !== null);
  const kind = useApp((s) => activeLayout(s).kind);
  const setLayoutKind = useApp((s) => s.setLayoutKind);
  if (!hasProject) return null;
  return (
    <div
      role="group"
      aria-label={t("panes.layout.label")}
      className="flex rounded-md border border-input p-px text-[11.5px]"
    >
      {KINDS.map((k) => (
        <button
          key={k}
          type="button"
          aria-pressed={kind === k}
          onClick={() => setLayoutKind(k)}
          className={cn(
            "rounded px-2 py-px",
            kind === k
              ? "bg-primary-soft text-primary"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t(`panes.layout.${k}`)}
        </button>
      ))}
    </div>
  );
}
