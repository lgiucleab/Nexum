/**
 * The marketplace sources of Claude and Codex accounts: each with Update and
 * Remove, plus a field to add one. Every change goes through `run`, so it
 * reaches all accounts when "All accounts" is on.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { MarketAction } from "../../lib/api";
import { useApp } from "../../stores/app";
import { useMarket } from "../../stores/market";
import { ResultsBar } from "./ResultsBar";

/** The list. */
export function MarketplacesView() {
  const { t } = useTranslation();
  const accounts = useApp((s) => s.accounts);
  const marketplaces = useMarket((s) => s.marketplaces);
  const results = useMarket((s) => s.results);
  const busy = useMarket((s) => s.busy);
  const run = useMarket((s) => s.run);
  const loadMarketplaces = useMarket((s) => s.loadMarketplaces);
  const [source, setSource] = useState("");

  /** Runs a marketplace change, then reads the list again. */
  async function change(action: MarketAction) {
    await run(action);
    await loadMarketplaces();
  }

  const button = "rounded-[7px] border border-input bg-muted px-2.5 py-1 text-[12px]";
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-3">
      <form
        className="flex max-w-[560px] gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const s = source.trim();
          if (!s) return;
          setSource("");
          void change({ kind: "marketplaceAdd", source: s });
        }}
      >
        <input
          value={source}
          onChange={(e) => setSource(e.target.value)}
          aria-label={t("market.marketplaceSource")}
          placeholder={t("market.marketplacePlaceholder")}
          className="min-w-0 flex-1 rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-foreground outline-none placeholder:text-faint focus:border-faint"
        />
        <button type="submit" disabled={busy} className={button}>
          {t("market.addMarketplace")}
        </button>
      </form>
      <ul className="flex flex-col">
        {marketplaces?.length === 0 && (
          <li className="text-[12.5px] text-faint">{t("market.noMarketplaces")}</li>
        )}
        {marketplaces?.map((mp) => (
          <li key={mp.name} className="flex items-center gap-3 border-b border-border py-2.5">
            <div className="min-w-0 flex-1">
              <div className="font-semibold">{mp.name}</div>
              <div className="truncate font-mono text-[11.5px] text-muted-foreground">
                {mp.source}
              </div>
            </div>
            <button
              type="button"
              disabled={busy}
              aria-label={t("market.updateMarketplace", { name: mp.name })}
              onClick={() => void change({ kind: "marketplaceUpdate", name: mp.name })}
              className={button}
            >
              {t("market.update")}
            </button>
            <button
              type="button"
              disabled={busy}
              aria-label={t("market.removeMarketplace", { name: mp.name })}
              onClick={() => void change({ kind: "marketplaceRemove", name: mp.name })}
              className={button}
            >
              {t("market.remove")}
            </button>
          </li>
        ))}
      </ul>
      {results && <ResultsBar results={results} accounts={accounts} />}
    </div>
  );
}
