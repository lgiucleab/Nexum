/**
 * Plugins › Connectors catalogue: well-known connectors, each with its own logo
 * and a one-click Add that runs the CLI's own `mcp add` in the built-in terminal
 * for the account shown. Signing in to the service is left to the CLI.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { Account, MarketItem } from "../../lib/api";
import { KNOWN_CONNECTORS } from "./known";
import { ServiceLogo } from "./ServiceLogo";
import { TerminalQueueDialog } from "./TerminalQueueDialog";

/** Props: the account to add to, its installed items, and what to do once a run ends. */
type Props = { account: Account; installed: MarketItem[]; onDone: () => void };

/** The catalogue grid. */
export function ConnectorCatalog({ account, installed, onDone }: Props) {
  const { t } = useTranslation();
  const [adding, setAdding] = useState<string | null>(null);
  // A connector counts as added when the CLI lists a server under the catalogue's name.
  const added = new Set(installed.filter((i) => i.kinds.connector).map((i) => i.name));
  return (
    <section aria-labelledby="catalog-title" className="mt-5">
      <h3 id="catalog-title" className="text-[14px] font-medium">
        {t("market.catalog.title")}
      </h3>
      <p className="mt-0.5 mb-3 text-[13px] text-muted">{t("market.catalog.hint")}</p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-2.5">
        {KNOWN_CONNECTORS.map((c) => (
          <li
            key={c.id}
            className="flex items-start gap-3 rounded-xl border border-border bg-surface-secondary p-3"
          >
            <ServiceLogo name={c.id} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-medium">{c.name}</div>
              <div className="text-[12.5px] text-muted">{t(`market.catalog.about.${c.id}`)}</div>
            </div>
            {added.has(c.id) ? (
              <span className="flex flex-none items-center gap-1.5 py-1 text-[12.5px] text-muted">
                <span aria-hidden className="size-[7px] rounded-full bg-attention" />
                {t("market.catalog.added")}
              </span>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                aria-label={t("market.catalog.addOne", { name: c.name })}
                onClick={() => setAdding(c.id)}
              >
                {t("market.catalog.add")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {adding && (
        <TerminalQueueDialog
          accounts={[account]}
          action={{ kind: "addKnownConnector", id: adding }}
          hint={t("market.catalog.terminalHint")}
          onDone={() => {
            setAdding(null);
            onDone();
          }}
        />
      )}
    </section>
  );
}
