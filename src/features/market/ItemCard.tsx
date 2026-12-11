/**
 * One marketplace card: initials, name, author or source, popularity, an
 * Installed pill, a two-line plain-text description, its kinds and a hooks
 * flag. Every string is untrusted and rendered as text only.
 */
import { useTranslation } from "react-i18next";
import { Tip } from "../../components/ui/tooltip";
import type { MarketItem, Popularity } from "../../lib/api";
import { cn } from "../../lib/cn";

/** Up to two letters from `name` for the avatar. */
function initials(name: string): string {
  const words = name.split(/[\s\-_/@.]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2);
  return letters.toUpperCase();
}

/** The popularity line ("★ 2.1K", "12K/week"), or null. */
function usePopularity(p: Popularity | null): string | null {
  const { t, i18n } = useTranslation();
  if (!p) return null;
  const n = new Intl.NumberFormat(i18n.language, { notation: "compact" }).format(p.value);
  if (p.kind === "stars") return t("market.stars", { n });
  if (p.kind === "weeklyDownloads") return t("market.downloads", { n });
  return t("market.installs", { n });
}

/** A card; clicking it calls `onOpen`. */
export function ItemCard({
  item,
  selected = false,
  onOpen,
}: {
  item: MarketItem;
  selected?: boolean;
  onOpen: (item: MarketItem) => void;
}) {
  const { t } = useTranslation();
  const popularity = usePopularity(item.popularity);
  const kinds = (["plugin", "skill", "connector"] as const).filter((k) => item.kinds[k]);
  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      aria-pressed={selected}
      className={cn(
        "flex flex-col gap-2 rounded-[11px] border bg-card px-3 py-3 text-left",
        selected ? "border-primary" : "border-input hover:border-faint",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className="grid h-7 w-7 flex-none place-items-center rounded-md bg-muted text-[11px] font-semibold text-muted-foreground"
        >
          {initials(item.name)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{item.name}</span>
          <span className="block truncate font-mono text-[11px] text-faint">
            {item.author ?? item.source}
          </span>
        </span>
        {item.installed && item.enabled === false ? (
          <span className="flex-none text-[11px] text-faint">{t("market.disabledPill")}</span>
        ) : item.installed ? (
          <span className="flex-none text-[11px] text-green">{t("market.installedPill")}</span>
        ) : (
          popularity && (
            <span className="flex-none text-[11px] text-muted-foreground">{popularity}</span>
          )
        )}
      </div>
      {item.description && (
        <p className="line-clamp-2 text-[12.5px] text-muted-foreground">{item.description}</p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {kinds.map((k) => (
          <span
            key={k}
            className="rounded-[5px] bg-muted px-1.5 text-[10.5px] text-muted-foreground"
          >
            {t(`market.kinds.${k}`)}
          </span>
        ))}
        {item.hooks && (
          <Tip label={t("market.hooksTip")}>
            <span
              data-testid="hooks-flag"
              className="rounded-[5px] bg-caution/10 px-1.5 text-[10.5px] text-caution"
            >
              {t("market.hooks")}
            </span>
          </Tip>
        )}
      </div>
    </button>
  );
}
