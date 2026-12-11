/**
 * Settings → Notifications: a switch per kind of native notification and the
 * "only when Nexum isn't in front" rule. Saved on this device as it changes.
 * The switches are `NotificationsPanel`, which the Settings page also shows.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import { cn } from "../../lib/cn";
import { KINDS, loadPrefs, savePrefs, type Prefs } from "./notify";

/** One row: its label, hint and switch. */
function Row(p: { name: string; hint: string; on: boolean; onToggle: () => void }) {
  return (
    <div className="flex items-center gap-3 border-b border-border py-2 last:border-b-0">
      <div className="flex-1">
        <div className="text-[13px] font-medium">{p.name}</div>
        <div className="text-[11.5px] text-faint">{p.hint}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={p.on}
        aria-label={p.name}
        onClick={p.onToggle}
        className={cn(
          "relative h-[17px] w-[30px] flex-none rounded-full transition-colors",
          p.on ? "bg-primary" : "bg-input",
        )}
      >
        <span
          className={cn(
            "absolute top-[2px] h-[13px] w-[13px] rounded-full transition-[left]",
            p.on ? "left-[15px] bg-primary-foreground" : "left-[2px] bg-muted-foreground",
          )}
        />
      </button>
    </div>
  );
}

/** The dialog; `onClose` hides it. */
export function NotificationsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[440px]">
        <DialogTitle>{t("notify.title")}</DialogTitle>
        <DialogDescription>{t("notify.body")}</DialogDescription>
        <NotificationsPanel />
        <div className="flex items-center justify-between text-[12px] text-faint">
          {t("notify.clickNote")}
          <button
            type="button"
            onClick={onClose}
            className="rounded-[7px] border border-input bg-muted px-3 py-1 text-foreground"
          >
            {t("notify.close")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The switches, saved as they change. */
export function NotificationsPanel() {
  const { t } = useTranslation();
  const [prefs, setPrefs] = useState(loadPrefs);

  /** Flips one setting and saves at once. */
  const toggle = (key: keyof Prefs) => {
    const next = { ...prefs, [key]: !prefs[key] };
    savePrefs(next);
    setPrefs(next);
  };

  return (
    <div>
      {[...KINDS, "onlyUnfocused" as const].map((k) => (
        <Row
          key={k}
          name={t(`notify.${k}`)}
          hint={t(`notify.${k}Hint`)}
          on={prefs[k]}
          onToggle={() => toggle(k)}
        />
      ))}
    </div>
  );
}
