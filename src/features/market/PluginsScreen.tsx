/**
 * The plugin marketplace screen: provider tabs and account picker on top,
 * sections on the left, then the Discover/Installed switch, search and the
 * catalog source line above the cards. Banners cover a missing CLI and a
 * provider with no account.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshIcon, SearchIcon } from "../../components/icons";
import type { Account, CatalogInfo, TerminalAction, View } from "../../lib/api";
import { cn } from "../../lib/cn";
import { useApp } from "../../stores/app";
import { targetAccounts, useMarket } from "../../stores/market";
import { AccountDialog } from "../accounts/AccountDialog";
import { SignInDialog } from "../accounts/SignInDialog";
import { AccountPicker } from "./AccountPicker";
import { ConnectorActions } from "./ConnectorActions";
import { ConsentDialog } from "./ConsentDialog";
import { DetailPanel } from "./DetailPanel";
import { InstallFromSource } from "./InstallFromSource";
import { ItemGrid } from "./ItemGrid";
import { MarketplacesView } from "./MarketplacesView";
import { ProviderTabs } from "./ProviderTabs";
import { SectionNav } from "./SectionNav";
import { TerminalQueueDialog } from "./TerminalQueueDialog";

/** How long typing must pause before the search runs. */
const SEARCH_DEBOUNCE_MS = 200;

/** "3 hours ago" in the interface language. */
function ago(iso: string, lng: string): string {
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  const fmt = new Intl.RelativeTimeFormat(lng, { numeric: "auto" });
  if (Math.abs(seconds) < 3600) return fmt.format(Math.round(seconds / 60), "minute");
  if (Math.abs(seconds) < 86400) return fmt.format(Math.round(seconds / 3600), "hour");
  return fmt.format(Math.round(seconds / 86400), "day");
}

/** "From geminicli.com · updated 3 hours ago" plus a refresh button, amber when stale. */
function SourceLine({ catalog, onRefresh }: { catalog: CatalogInfo; onRefresh: () => void }) {
  const { t, i18n } = useTranslation();
  const text = catalog.fetchedAt
    ? t("market.source", { source: catalog.source, when: ago(catalog.fetchedAt, i18n.language) })
    : t("market.sourceNever", { source: catalog.source });
  return (
    <span className={cn("ml-auto text-[12.5px]", catalog.stale ? "text-caution" : "text-faint")}>
      {text}
      {catalog.stale && ` · ${t("market.stale")}`}
      {catalog.stale && catalog.error && ` (${catalog.error})`}
      <button
        type="button"
        aria-label={t("market.refresh")}
        onClick={onRefresh}
        className="ml-1.5 inline-grid align-middle hover:text-foreground"
      >
        <RefreshIcon width={12} height={12} />
      </button>
    </span>
  );
}

/** The Discover / Installed switch. */
function ViewSwitch({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  const { t } = useTranslation();
  return (
    <div
      role="radiogroup"
      aria-label={t("market.viewLabel")}
      className="flex rounded-lg border border-input p-0.5"
    >
      {(["discover", "installed"] as const).map((v) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={v === view}
          onClick={() => onChange(v)}
          className={cn(
            "rounded-md px-3 py-0.5 text-[13px]",
            v === view
              ? "text-foreground shadow-[inset_0_0_0_1.5px_var(--color-primary)]"
              : "text-muted-foreground",
          )}
        >
          {t(`market.${v}`)}
        </button>
      ))}
    </div>
  );
}

/** The whole screen. */
export function PluginsScreen() {
  const { t } = useTranslation();
  const allAccounts = useApp((s) => s.accounts);
  const refreshAccount = useApp((s) => s.refreshAccount);
  const m = useMarket();
  const accounts = allAccounts.filter((a) => a.client === m.client);
  const accountId = m.accountByClient[m.client];
  const [query, setQuery] = useState(m.search);
  const [adding, setAdding] = useState(false);
  const [signIn, setSignIn] = useState<Account | null>(null);
  const [terminal, setTerminal] = useState<TerminalAction | null>(null);
  // An npm package typed into the OpenCode field, waiting for the npm warning's OK.
  const [npmPending, setNpmPending] = useState<string | null>(null);
  const clientName = t(`clients.${m.client}`);
  const current = accounts.find((a) => a.id === accountId);

  // Pick the provider's first account once one exists (also after adding one here).
  const { setClient, setSearch, load, loadMarketplaces } = m;
  const hasAccount = accounts.length > 0;
  useEffect(() => {
    if (!accountId && hasAccount) setClient(m.client);
  }, [accountId, hasAccount, m.client, setClient]);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, setSearch]);

  useEffect(() => {
    void load();
  }, [load, accountId, m.client, m.section, m.view, m.search]);

  useEffect(() => {
    if (m.showMarketplaces) void loadMarketplaces();
  }, [loadMarketplaces, m.showMarketplaces, accountId]);

  const withMarketplaces = m.client === "claude" || m.client === "codex";
  // Claude and Codex list skills and connectors only once installed; there is no public catalog.
  const noCatalog =
    withMarketplaces &&
    m.view === "discover" &&
    (m.section === "skills" || m.section === "connectors");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="border-b border-border px-6 pt-4">
        <div className="mb-3 flex items-center gap-3">
          <h2 className="text-[18px] font-semibold">{t("market.title")}</h2>
          <AccountPicker accounts={accounts} />
        </div>
        <ProviderTabs value={m.client} onChange={setClient} />
      </header>
      <div className="flex min-h-0 flex-1">
        <SectionNav
          section={m.section}
          marketplaces={m.showMarketplaces && withMarketplaces}
          withMarketplaces={withMarketplaces}
          onSection={(s) => {
            m.setShowMarketplaces(false);
            m.setSection(s);
          }}
          onMarketplaces={() => m.setShowMarketplaces(true)}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          {!hasAccount ? (
            <div className="m-6 flex items-center gap-3 rounded-[10px] border border-input bg-card px-4 py-3 text-[13.5px] text-muted-foreground">
              {t("market.noAccounts", { client: clientName })}
              <button
                type="button"
                onClick={() => setAdding(true)}
                className="ml-auto rounded-[7px] bg-primary px-3 py-1 font-semibold text-primary-foreground"
              >
                {t("market.addAccount", { client: clientName })}
              </button>
            </div>
          ) : m.showMarketplaces && withMarketplaces ? (
            <MarketplacesView />
          ) : (
            <>
              <div className="flex items-center gap-2.5 px-6 py-3">
                <ViewSwitch view={m.view} onChange={m.setView} />
                <label className="flex max-w-[420px] min-w-0 flex-1 items-center gap-2 rounded-lg border border-input px-2.5 py-1.5 text-faint focus-within:border-faint">
                  <SearchIcon />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t("market.search")}
                    aria-label={t("market.search")}
                    className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-faint"
                  />
                </label>
                {m.section === "connectors" && current && (
                  <ConnectorActions account={current} onDone={() => void load(true)} />
                )}
                {m.page?.catalog && (
                  <SourceLine catalog={m.page.catalog} onRefresh={() => void load(true)} />
                )}
              </div>
              {m.view === "discover" && (m.client === "gemini" || m.client === "open_code") && (
                <InstallFromSource
                  client={m.client}
                  onInstall={(id) =>
                    m.client === "gemini" ? setTerminal({ kind: "install", id }) : setNpmPending(id)
                  }
                />
              )}
              {npmPending && (
                <div className="mx-6 mb-3 max-w-[560px]">
                  <ConsentDialog
                    consent={{ kind: "npm" }}
                    clientName={clientName}
                    onConfirm={() => {
                      setNpmPending(null);
                      void m.run({ kind: "install", id: npmPending, accept: null });
                    }}
                    onCancel={() => setNpmPending(null)}
                  />
                </div>
              )}
              {m.page?.cliMissing && (
                <p className="mx-6 mb-3 rounded-[10px] border border-warn-line bg-warn-bg px-3 py-2 text-[13px] text-warn-text">
                  {t("market.cliMissing", { client: clientName })}
                </p>
              )}
              {noCatalog && (
                <p className="mx-6 mb-3 text-[13px] text-faint">
                  {t("market.noCatalog", { client: clientName })}
                </p>
              )}
              {!m.page && m.busy && (
                <p className="px-6 py-6 text-[13.5px] text-faint">{t("market.loading")}</p>
              )}
              {m.page && (
                <ItemGrid
                  page={m.page}
                  selectedId={m.selected?.item.id ?? null}
                  empty={t("market.empty")}
                  onOpen={(item) => void m.select(item.id)}
                />
              )}
            </>
          )}
        </div>
        {hasAccount && !(m.showMarketplaces && withMarketplaces) && (
          <DetailPanel onTerminal={setTerminal} />
        )}
      </div>
      {adding && (
        <AccountDialog
          open
          editing={null}
          client={m.client}
          onOpenChange={(o) => !o && setAdding(false)}
          onAdded={(a) => (a.configDir === null ? void refreshAccount(a.id) : setSignIn(a))}
        />
      )}
      {terminal && (
        <TerminalQueueDialog
          accounts={targetAccounts(m, allAccounts)}
          action={terminal}
          intro={
            terminal.kind === "install" ? t("market.geminiIntro", { url: terminal.id }) : undefined
          }
          hint={
            terminal.kind !== "setup"
              ? undefined
              : t(m.client === "claude" ? "market.setupHint" : "market.setupHintAsk")
          }
          onDone={(results) => {
            if (terminal.kind === "install") m.recordResults(results);
            setTerminal(null);
            void load(true);
            if (m.selected) void m.select(m.selected.item.url ?? m.selected.item.id, true);
          }}
        />
      )}
      {signIn && <SignInDialog account={signIn} onClose={() => setSignIn(null)} />}
    </div>
  );
}
