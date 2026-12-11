/**
 * The right-hand panel for the selected item: what it is, where a run goes,
 * one button per verb the backend allows, the consent box and the results.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { XIcon } from "../../components/icons";
import type { MarketAction, RunResult, TerminalAction, Verb } from "../../lib/api";
import { useApp } from "../../stores/app";
import { targetAccounts, useMarket } from "../../stores/market";
import { ConsentDialog, type Consent } from "./ConsentDialog";
import { OpenCodeUninstallDialog } from "./OpenCodeUninstallDialog";
import { ResultsBar } from "./ResultsBar";

/** A pending consent and the run it confirms. */
type Pending = { consent: Consent; action: MarketAction; accountIds?: string[] };

/** The panel; `onTerminal` starts a run in the built-in terminal (Set up, Gemini installs). */
export function DetailPanel({ onTerminal }: { onTerminal: (action: TerminalAction) => void }) {
  const { t } = useTranslation();
  const accounts = useApp((s) => s.accounts);
  const m = useMarket();
  const [pending, setPending] = useState<Pending | null>(null);
  const [ocUninstall, setOcUninstall] = useState(false);
  if (!m.selected) return null;
  const { item, installFlow } = m.selected;
  const targets = targetAccounts(m, accounts);
  const clientName = t(`clients.${m.client}`);
  const target = m.allAccounts
    ? t("market.allAccounts", { client: clientName, count: targets.length })
    : (targets[0]?.name ?? "");

  /**
   * Runs `action`; a re-run (with `accountIds`) merges into the last results.
   * Accounts whose CLI declared a command get the consent box, flagged as
   * changed when that happens again after a confirmation.
   */
  async function go(action: MarketAction, accountIds?: string[]) {
    const before = m.results ?? [];
    let results: RunResult[] = await m.run(action, accountIds);
    if (accountIds) {
      results = [...before.filter((r) => !accountIds.includes(r.accountId)), ...results];
      m.recordResults(results);
    }
    // Installed, enabled and the allowed verbs changed; read them again. A
    // Gemini row is found by its URL both before and after an install.
    await m.select(m.client === "gemini" ? (item.url ?? item.id) : item.id, true);
    const asking = results.filter((r) => r.shownCommand);
    const shown = asking[0]?.shownCommand;
    setPending(
      shown
        ? {
            consent: { kind: "command", shown, changed: accountIds !== undefined },
            action,
            accountIds: asking.map((r) => r.accountId),
          }
        : null,
    );
  }

  /** What one verb button does. */
  function act(verb: Verb) {
    const id = item.id;
    switch (verb) {
      case "install":
        if (installFlow === "terminal") return onTerminal({ kind: "install", id });
        if (installFlow === "warn")
          return setPending({
            consent: { kind: "npm" },
            action: { kind: "install", id, accept: null },
          });
        return void go({ kind: "install", id, accept: null });
      case "update":
        return void go({ kind: "update", id, accept: null });
      case "uninstall":
        // OpenCode has no uninstall command: the user edits their config file.
        if (m.client === "open_code") return setOcUninstall(true);
        return void go({ kind: verb, id });
      case "enable":
      case "disable":
        return void go({ kind: verb, id });
      case "remove":
        return void go({ kind: "connectorRemove", name: item.name });
      case "setup":
        return onTerminal({ kind: "setup", id });
      case "openFolder":
        return void m.openFolder(id);
    }
  }

  /** Confirms the pending consent: the declared command's hash, or the npm warning. */
  function confirm() {
    if (!pending) return;
    const { consent, action, accountIds } = pending;
    setPending(null);
    if (consent.kind === "npm") return void go(action);
    if (consent.kind !== "command") return;
    if (action.kind === "install" || action.kind === "update")
      void go({ ...action, accept: consent.shown.sha256 }, accountIds);
  }

  /** A verb's button label. */
  const label = (verb: Verb) =>
    verb === "install" && targets.length > 1
      ? t("market.installIn", { count: targets.length })
      : t(`market.${verb}`);

  return (
    <aside className="flex w-[340px] flex-none flex-col gap-3 overflow-y-auto border-l border-border bg-card p-[18px]">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-semibold break-words">{item.name}</h3>
          <div className="font-mono text-[11.5px] break-all text-muted-foreground">
            {item.id}
            {item.version && ` · ${t("market.version", { version: item.version })}`}
          </div>
        </div>
        <button
          type="button"
          aria-label={t("market.close")}
          onClick={() => void m.select(null)}
          className="text-faint hover:text-foreground"
        >
          <XIcon />
        </button>
      </div>
      {item.author && <div className="text-[12px] text-muted-foreground">{item.author}</div>}
      {item.description && (
        <p className="text-[12.5px] text-muted-foreground">{item.description}</p>
      )}
      {item.url && <div className="font-mono text-[11px] break-all text-faint">{item.url}</div>}
      {item.hooks && <p className="text-[11.5px] text-caution">{t("market.hooksTip")}</p>}
      {targets.length > 0 && (
        <div className="text-[12px] text-muted-foreground">{t("market.into", { target })}</div>
      )}
      <div className="flex flex-wrap gap-2">
        {item.verbs.map((verb) => (
          <button
            key={verb}
            type="button"
            disabled={m.busy || targets.length === 0}
            onClick={() => act(verb)}
            className={
              verb === "install"
                ? "rounded-[7px] bg-primary px-3 py-1.5 text-[12.5px] font-semibold text-primary-foreground disabled:opacity-50"
                : "rounded-[7px] border border-input bg-muted px-3 py-1.5 text-[12.5px] disabled:opacity-50"
            }
          >
            {label(verb)}
          </button>
        ))}
      </div>
      {pending && (
        <ConsentDialog
          consent={pending.consent}
          clientName={clientName}
          onConfirm={confirm}
          onCancel={() => setPending(null)}
        />
      )}
      {m.results && <ResultsBar results={m.results} accounts={accounts} />}
      {ocUninstall && targets[0] && (
        <OpenCodeUninstallDialog
          accountId={targets[0].id}
          pkg={item.id}
          onClose={() => {
            setOcUninstall(false);
            void m.load(true);
            void m.select(item.id, true);
          }}
        />
      )}
    </aside>
  );
}
