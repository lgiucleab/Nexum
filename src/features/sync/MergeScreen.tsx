/**
 * The one-time merge list after joining with data already on this device:
 * every likely pair starts ticked, and only ticked pairs are merged.
 */
import { useState } from "react";
import { ArrowRightIcon } from "../../components/icons";
import { useTranslation } from "react-i18next";
import type { MergePair } from "../../lib/api";
import { btnGhost, btnPrimary, footer, heading } from "./ui";

/** Lists `pairs`; `onMerge` gets the ticked ones (none = keep all separate). */
export function MergeScreen({
  pairs,
  onMerge,
  busy = false,
}: {
  pairs: MergePair[];
  onMerge: (picks: MergePair[]) => void;
  busy?: boolean;
}) {
  const { t } = useTranslation();
  const [ticked, setTicked] = useState(() => new Set(pairs.map((p) => p.local)));
  const picks = pairs.filter((p) => ticked.has(p.local));

  /** Ticks or unticks the pair whose local record is `id`. */
  const toggle = (id: string) => {
    const next = new Set(ticked);
    if (!next.delete(id)) next.add(id);
    setTicked(next);
  };

  return (
    <div className="flex flex-col gap-3">
      <h3 className={heading}>{t("sync.mergeTitle")}</h3>
      <p className="text-muted-foreground">{t("sync.mergeBody")}</p>
      {pairs.map((p) => (
        <label
          key={p.local}
          className="flex cursor-pointer items-center gap-2.5 rounded-[10px] border border-border bg-background px-3 py-2.5"
        >
          <input
            type="checkbox"
            className="h-4 w-4 accent-primary"
            checked={ticked.has(p.local)}
            onChange={() => toggle(p.local)}
          />
          <b>{p.name}</b>
          <span className="text-[12px] text-faint">
            {t(p.kind === "project" ? "sync.kindProject" : "sync.kindAccount")}
          </span>
          <ArrowRightIcon className="ml-auto text-faint" />
          <span className="text-[12px] text-faint">{t("sync.synced")}</span>
        </label>
      ))}
      <div className={footer}>
        <button type="button" className={btnGhost} disabled={busy} onClick={() => onMerge([])}>
          {t("sync.keepSeparate")}
        </button>
        <button
          type="button"
          className={btnPrimary}
          disabled={busy || picks.length === 0}
          onClick={() => onMerge(picks)}
        >
          {t("sync.mergeCount", { count: picks.length })}
        </button>
      </div>
    </div>
  );
}
