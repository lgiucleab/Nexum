/**
 * What is installed for one CLI, as Claude-style setting rows grouped into
 * Connectors, Plugins and Skills: logo, name, description, Remove and an
 * on/off switch. Clicking a name opens the detail panel (update, set up,
 * open folder). Below, plugins from the user's other computers that aren't
 * here yet, each with Install. Every string is untrusted and rendered as text.
 */
import { useTranslation } from "react-i18next";
import { Switch } from "../../components/ui/switch";
import type { MarketItem, SyncedPlugin } from "../../lib/api";
import { ServiceLogo } from "./ServiceLogo";

/** The groups, in the order shown. */
const GROUPS = ["connectors", "plugins", "skills"] as const;
type Group = (typeof GROUPS)[number];

/** Which group an item goes in: a plugin may also bring skills or a connector. */
function groupOf(item: MarketItem): Group {
  if (item.kinds.plugin) return "plugins";
  if (item.kinds.connector) return "connectors";
  return "skills";
}

/** The group heading. */
function Heading({ children }: { children: string }) {
  return (
    <h3 className="mt-5 mb-0.5 text-[12.5px] font-medium text-muted-foreground">{children}</h3>
  );
}

/** Small text button used for Remove and Install. */
const textButton =
  "flex-none rounded-md px-2 py-1 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50";

/** The grouped rows. */
export function InstalledList({
  items,
  elsewhere,
  busy,
  onOpen,
  onToggle,
  onRemove,
  onInstall,
}: {
  items: MarketItem[];
  /** Plugins on the user's other computers that aren't installed here. */
  elsewhere: SyncedPlugin[];
  busy: boolean;
  onOpen: (item: MarketItem) => void;
  onToggle: (item: MarketItem) => void;
  onRemove: (item: MarketItem) => void;
  onInstall: (plugin: SyncedPlugin) => void;
}) {
  const { t } = useTranslation();
  return (
    <div>
      {GROUPS.map((g) => {
        const rows = items.filter((i) => groupOf(i) === g);
        if (rows.length === 0) return null;
        return (
          <section key={g}>
            <Heading>{t(`market.groups.${g}`)}</Heading>
            <div className="flex flex-col divide-y divide-border">
              {rows.map((item) => {
                const removable = item.verbs.includes("uninstall") || item.verbs.includes("remove");
                const toggles = item.verbs.includes("enable") || item.verbs.includes("disable");
                return (
                  <div key={item.id} className="flex items-center gap-3 py-[11px]">
                    <ServiceLogo name={item.name} />
                    <button
                      type="button"
                      onClick={() => onOpen(item)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span className="block truncate">{item.name}</span>
                      <span className="block truncate text-[13px] text-muted-foreground">
                        {[item.description, item.source].filter(Boolean).join(" · ")}
                      </span>
                    </button>
                    {item.hooks && (
                      <span
                        data-testid="hooks-flag"
                        title={t("market.hooksTip")}
                        className="flex-none rounded-[5px] bg-caution/10 px-1.5 text-[11.5px] text-caution"
                      >
                        {t("market.hooks")}
                      </span>
                    )}
                    {removable && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onRemove(item)}
                        className={textButton}
                      >
                        {t("market.remove")}
                      </button>
                    )}
                    {toggles && (
                      <Switch
                        aria-label={t("market.enabledLabel", { name: item.name })}
                        checked={item.enabled !== false}
                        disabled={busy}
                        onCheckedChange={() => onToggle(item)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
      {elsewhere.length > 0 && (
        <section>
          <Heading>{t("market.groups.elsewhere")}</Heading>
          <div className="flex flex-col divide-y divide-border">
            {elsewhere.map((p) => (
              <div key={p.itemId} className="flex items-center gap-3 py-[11px]">
                <ServiceLogo name={p.name} />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onInstall(p)}
                  className={textButton}
                >
                  {t("market.install")}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
