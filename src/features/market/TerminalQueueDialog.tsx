/**
 * Runs one terminal action per account, one after another, in the built-in
 * terminal. Each run's exit code becomes that account's result; closing early
 * records the accounts that never ran.
 */
import { Channel } from "@tauri-apps/api/core";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Terminal } from "../../components/LazyTerminal";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import {
  marketTerminal,
  type Account,
  type PtyMessage,
  type RunResult,
  type TerminalAction,
} from "../../lib/api";

/** The queue for `accounts`; `onDone` gets one result per account. */
export function TerminalQueueDialog({
  accounts,
  action,
  intro,
  hint,
  onDone,
}: {
  accounts: Account[];
  action: TerminalAction;
  /** Shown before the first run, with a Start button. */
  intro?: string;
  hint?: string;
  onDone: (results: RunResult[]) => void;
}) {
  const { t } = useTranslation();
  const [started, setStarted] = useState(!intro);
  const [index, setIndex] = useState(0);
  const [results, setResults] = useState<RunResult[]>([]);
  const account = accounts[index];
  // The current run has exited when its result is in.
  const exited = results.length > index;

  const open = useCallback(
    (cols: number, rows: number, ch: Channel<PtyMessage>) =>
      marketTerminal(account.id, action, cols, rows, ch),
    [account.id, action],
  );
  const onExit = useCallback(
    (code: number | null) =>
      setResults((r) =>
        r.length > index
          ? r
          : [
              ...r,
              {
                accountId: account.id,
                ok: code === 0,
                message: code === 0 ? "" : t("market.exitCode", { code: code ?? "?" }),
                shownCommand: null,
              },
            ],
      ),
    [account.id, index, t],
  );

  /** Ends the queue; accounts without a result are recorded as not run. */
  function finish() {
    const rest = accounts.slice(results.length).map((a) => ({
      accountId: a.id,
      ok: false,
      message: t("market.notRun"),
      shownCommand: null,
    }));
    onDone([...results, ...rest]);
  }

  const last = index === accounts.length - 1;
  return (
    <Dialog open onOpenChange={(o) => !o && finish()}>
      <DialogContent
        className="w-[720px]"
        // Esc typed into the terminal must not close the dialog and kill a running install.
        onEscapeKeyDown={(e) => started && !exited && e.preventDefault()}
      >
        <DialogTitle>
          {t("market.terminalTitle", { client: t(`clients.${account.client}`) })}
          {accounts.length > 1 && ` · ${account.name}`}
        </DialogTitle>
        <DialogDescription>
          {started ? (hint ?? t("market.terminalHint")) : intro}
        </DialogDescription>
        {started ? (
          <div className="h-[380px] overflow-hidden rounded-lg border border-input bg-background">
            <Terminal key={account.id} open={open} onExit={onExit} />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setStarted(true)}
            className="self-start rounded-[7px] bg-primary px-3 py-1.5 font-semibold text-primary-foreground"
          >
            {t("market.start")}
          </button>
        )}
        {exited && (
          <button
            type="button"
            onClick={() => (last ? finish() : setIndex(index + 1))}
            className="self-end rounded-[7px] bg-primary px-3 py-1.5 font-semibold text-primary-foreground"
          >
            {last ? t("market.done") : t("market.next", { name: accounts[index + 1].name })}
          </button>
        )}
      </DialogContent>
    </Dialog>
  );
}
