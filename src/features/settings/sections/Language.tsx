/**
 * Settings → Language: English or Spanish, kept on this device. Also holds
 * `Choice`, the text radio both this section and Appearance use.
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { setLanguage } from "../../../i18n";
import { cn } from "../../../lib/cn";
import { card } from "../../sync/ui";

/** One option of a text radio group: a dot that fills when picked. */
export function Choice(p: { on: boolean; onPick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={p.on}
      onClick={p.onPick}
      className={cn(
        "flex items-center gap-2 py-1 text-left text-[13px]",
        p.on ? "text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-3.5 place-items-center rounded-full border",
          p.on ? "border-primary" : "border-input",
        )}
      >
        {p.on && <span className="size-1.5 rounded-full bg-primary" />}
      </span>
      {p.children}
    </button>
  );
}

/** The Language section. */
export function LanguageSection() {
  const { t, i18n } = useTranslation();
  return (
    <div
      className={`${card} flex flex-wrap gap-5`}
      role="radiogroup"
      aria-label={t("settings.language")}
    >
      {(["en", "es"] as const).map((lng) => (
        <Choice key={lng} on={i18n.language === lng} onPick={() => setLanguage(lng)}>
          {t(`settings.${lng}`)}
        </Choice>
      ))}
    </div>
  );
}
