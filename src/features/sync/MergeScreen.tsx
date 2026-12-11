/**
 * The one-time merge list after joining with data already on this device:
 * every likely pair starts ticked, and only ticked pairs are merged.
 */
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { useState } from "react";
import { ArrowRightIcon } from "../../components/icons";
import { useTranslation } from "react-i18next";
import type { MergePair } from "../../lib/api";
import { footer, heading } from "./ui";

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
          <Switch size="sm" checked={ticked.has(p.local)} onCheckedChange={() => toggle(p.local)} />
          <b>{p.name}</b>
          <span className="text-[12px] text-faint">
            {t(p.kind === "project" ? "sync.kindProject" : "sync.kindAccount")}
          </span>
          <ArrowRightIcon className="ml-auto text-faint" />
          <span className="text-[12px] text-faint">{t("sync.synced")}</span>
        </label>
      ))}
      <div className={footer}>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => onMerge([])}>
          {t("sync.keepSeparate")}
        </Button>
        <Button
          type="button"
          variant="default"
          disabled={busy || picks.length === 0}
          onClick={() => onMerge(picks)}
        >
          {t("sync.mergeCount", { count: picks.length })}
        </Button>
      </div>
    </div>
  );
}
