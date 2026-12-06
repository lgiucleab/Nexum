/**
 * Debug screen: the backend test bench next to a terminal, which shows the
 * shell or an account's sign-in. Throwaway UI until plan 1b's real window.
 */
import { Channel } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { accountsLogin, appStatus, type ApiError, type PtyMessage } from "../../lib/api";
import { EventLog } from "./EventLog";
import { TerminalPane } from "./TerminalPane";

/** Two panes side by side, each with a small header. */
export function DebugScreen() {
  const { t } = useTranslation();
  const [startupError, setStartupError] = useState<string | null>(null);
  const [loginFor, setLoginFor] = useState<string | null>(null);

  useEffect(() => {
    appStatus().catch((e: ApiError) => setStartupError(t(`errors.${e.code}`)));
  }, [t]);

  // A new function per account, so the terminal restarts with that sign-in.
  const open = useMemo(
    () =>
      loginFor
        ? (cols: number, rows: number, ch: Channel<PtyMessage>) =>
            accountsLogin(loginFor, cols, rows, ch)
        : undefined,
    [loginFor],
  );

  if (startupError) return <p className="p-6 text-sm text-red-300">{startupError}</p>;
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
            <EventLog onLogin={setLoginFor} />
          </div>
        </section>
        <section className="flex min-h-0 flex-col">
          <h2 className="border-b border-neutral-800 px-3 py-1.5 text-xs uppercase tracking-wide text-neutral-500">
            {t("debug.terminal.title")}
          </h2>
          <div className="min-h-0 flex-1">
            <TerminalPane key={loginFor ?? "shell"} open={open} />
          </div>
        </section>
      </div>
    </div>
  );
}
