/**
 * The account's five-hour window in a pane footer: percent used, time until
 * it resets, and a small bar.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { UsageSnapshot } from "../../lib/api";
import { DOT } from "../chat/format";

/** Nothing before the first reading; otherwise "31% · 3h 12m" and a 46×4 bar. */
export function UsageMeter({ usage }: { usage: UsageSnapshot | null | undefined }) {
  const { t } = useTranslation();
  // The countdown moves on its own; a minute's precision is all it shows.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const pct = usage?.usage.five_hour_pct;
  if (pct == null) return null;
  const left = usage?.usage.five_hour_resets_at
    ? Date.parse(usage.usage.five_hour_resets_at) - now
    : NaN;
  const resets =
    left > 0
      ? t("panes.resetsIn", {
          h: Math.floor(left / 3_600_000),
          m: Math.floor((left % 3_600_000) / 60_000),
        })
      : null;
  const shown = Math.round(pct);
  return (
    <span className="ml-auto flex items-center gap-1.5">
      {[t("panes.percent", { pct: shown }), resets].filter(Boolean).join(DOT)}
      <span className="block h-1 w-[46px] overflow-hidden rounded-sm bg-input">
        <span
          className="block h-full bg-muted-foreground"
          style={{ width: `${Math.min(shown, 100)}%` }}
        />
      </span>
    </span>
  );
}
