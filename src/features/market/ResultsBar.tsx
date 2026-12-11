/**
 * The last run's per-account outcome: "✓ Work, Personal" then one
 * "✕ Client: <message>" line per failure, and the restart note for each
 * account that succeeded and has a live session.
 */
import { useTranslation } from "react-i18next";
import type { Account, RunResult } from "../../lib/api";
import { useApp } from "../../stores/app";

/** The results box for `results`. */
export function ResultsBar({ results, accounts }: { results: RunResult[]; accounts: Account[] }) {
  const { t } = useTranslation();
  const sessions = useApp((s) => s.sessions);
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? id;
  const ok = results.filter((r) => r.ok);
  // A row waiting for consent is shown by the consent box, not as a failure.
  const failed = results.filter((r) => !r.ok && !r.shownCommand);
  // Running CLIs read plugins at start, so a live session needs a restart to see the change.
  const live = new Set(
    Object.values(sessions)
      .flat()
      .filter((s) => s.status === "idle" || s.status === "running")
      .map((s) => s.accountId),
  );
  if (ok.length === 0 && failed.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-[11px] tracking-[.04em] text-faint uppercase">
        {t("market.lastResult")}
      </div>
      <div className="flex flex-col gap-1 rounded-[9px] border border-input px-3 py-2 text-[12px]">
        {ok.length > 0 && (
          <span className="text-green">
            {t("market.resultOk", { names: ok.map((r) => name(r.accountId)).join(", ") })}
          </span>
        )}
        {failed.map((r) => (
          <span key={r.accountId} className="text-red">
            {t("market.resultFailed", { name: name(r.accountId), message: r.message })}
          </span>
        ))}
      </div>
      {ok
        .filter((r) => live.has(r.accountId))
        .map((r) => (
          <p key={r.accountId} className="text-[11.5px] text-faint">
            {t("market.restart", { name: name(r.accountId) })}
          </p>
        ))}
    </div>
  );
}
