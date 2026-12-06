/**
 * Phase 0 debug screen: the chat event log (spikes 1–3) next to a terminal
 * (spike 5). Throwaway UI for validating the backend, not the real design.
 */
import { useTranslation } from "react-i18next";
import { EventLog } from "./EventLog";
import { TerminalPane } from "./TerminalPane";

/** Two panes side by side, each with a small header. */
export function DebugScreen() {
  const { t } = useTranslation();
  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-baseline gap-3 border-b border-neutral-800 px-4 py-2">
        <h1 className="text-sm font-semibold">{t("app.title")}</h1>
        <span className="text-xs text-neutral-500">{t("app.tagline")}</span>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-neutral-800">
        <section className="flex min-h-0 flex-col">
          <h2 className="border-b border-neutral-800 px-3 py-1.5 text-xs uppercase tracking-wide text-neutral-500">
            {t("debug.chat.title")}
          </h2>
          <div className="min-h-0 flex-1">
            <EventLog />
          </div>
        </section>
        <section className="flex min-h-0 flex-col">
          <h2 className="border-b border-neutral-800 px-3 py-1.5 text-xs uppercase tracking-wide text-neutral-500">
            {t("debug.terminal.title")}
          </h2>
          <div className="min-h-0 flex-1">
            <TerminalPane />
          </div>
        </section>
      </div>
    </div>
  );
}
