/**
 * "Share config": copies one Claude account's own files (CLAUDE.md, settings,
 * skills…) to other Claude accounts. Shows how each account compares, warns
 * about hooks that name the source's folder, and backs up what it replaces.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import * as api from "../../lib/api";
import type { ApiError, ItemState, SharedStatus } from "../../lib/api";
import { cn } from "../../lib/cn";
import { useApp } from "../../stores/app";
import { accountMark } from "./mark";

const STATE_CLASS: Record<ItemState, string> = {
  same: "text-faint",
  differs: "text-primary",
  missing: "text-muted-foreground",
};

/** The dialog; `onClose` hides it. */
export function SharedConfigDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const accounts = useApp((s) => s.accounts);
  const claude = accounts.filter((a) => a.client === "claude");
  const [source, setSource] = useState(
    () => (claude.find((a) => a.configDir === null) ?? claude[0])?.id ?? "",
  );
  const [status, setStatus] = useState<SharedStatus | null>(null);
  // Unticked items and accounts: every one the source can copy starts ticked.
  const [offItems, setOffItems] = useState<Set<string>>(new Set());
  const [offTargets, setOffTargets] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);

  // Bumped after a copy so the table is read again.
  const [reads, setReads] = useState(0);
  useEffect(() => {
    if (!source) return;
    let live = true;
    api.sharedConfigStatus(source).then(
      (st) => live && setStatus(st),
      (e: ApiError) => useApp.setState({ error: e }),
    );
    return () => {
      live = false;
    };
  }, [source, reads]);

  const sourceName = claude.find((a) => a.id === source)?.name ?? "";
  const items = (status?.items ?? []).filter((i) => i.count !== null && !offItems.has(i.name));
  const targets = (status?.targets ?? []).filter((x) => !offTargets.has(x.accountId));
  // Whether some ticked cell is not already "same": otherwise a copy would do nothing.
  const changes = targets.some((x) =>
    items.some((i) => x.states[status!.items.indexOf(i)] !== "same"),
  );

  /** Copies the ticked items to the ticked accounts, then reads the table again. */
  async function copy() {
    setBusy(true);
    try {
      const r = await api.sharedConfigCopy(
        source,
        targets.map((x) => x.accountId),
        items.map((i) => i.name),
      );
      setDone(r.backedUp);
      setReads((n) => n + 1);
    } catch (e) {
      useApp.setState({ error: e as ApiError });
    }
    setBusy(false);
  }

  /** Adds or removes `key` from a set held in state. */
  const toggle = (set: (f: (s: Set<string>) => Set<string>) => void, key: string) =>
    set((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[640px]">
        <DialogTitle>{t("shared.title")}</DialogTitle>
        <DialogDescription>{t("shared.body")}</DialogDescription>
        <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
          {t("shared.from")}
          <select
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              // The old table belongs to the old source: no copying from it meanwhile.
              setStatus(null);
              setDone(null);
            }}
            className="rounded-md border border-input bg-muted px-2 py-1 text-[13px] text-foreground"
          >
            {claude.map((a) => (
              <option key={a.id} value={a.id}>
                {a.configDir === null ? `${a.name} · ${t("shared.defaultLogin")}` : a.name}
              </option>
            ))}
          </select>
        </label>
        {status && status.targets.length === 0 && (
          <p className="text-[12px] text-primary">{t("shared.noTargets")}</p>
        )}
        {status && status.targets.length > 0 && (
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr className="border-b border-border text-left text-[11px] text-faint">
                <th className="px-2 py-1.5 font-medium">{t("shared.item")}</th>
                {status.targets.map((x) => {
                  const a = claude.find((c) => c.id === x.accountId);
                  return (
                    <th key={x.accountId} className="px-2 py-1.5 text-center font-medium">
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          aria-label={a?.name}
                          checked={!offTargets.has(x.accountId)}
                          onChange={() => toggle(setOffTargets, x.accountId)}
                          className="accent-primary"
                        />
                        <span style={{ color: a?.color }}>{a && accountMark(a)}</span>
                        {a?.name}
                      </label>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {status.items.map((item, i) => (
                <tr
                  key={item.name}
                  className={cn("border-b border-border", item.count === null && "text-faint")}
                >
                  <td className="px-2 py-1.5">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        aria-label={item.name}
                        disabled={item.count === null}
                        checked={item.count !== null && !offItems.has(item.name)}
                        onChange={() => toggle(setOffItems, item.name)}
                        className="accent-primary"
                      />
                      <span className="font-mono">{item.name}</span>
                      <span className="text-faint">
                        {item.count === null
                          ? t("shared.notInSource", { account: sourceName })
                          : item.name.includes(".")
                            ? null
                            : t("shared.files", { count: item.count })}
                      </span>
                    </label>
                  </td>
                  {status.targets.map((x) => {
                    const st = x.states[i];
                    return (
                      <td
                        key={x.accountId}
                        className={cn(
                          "px-2 py-1.5 text-center font-mono text-[11px]",
                          st && STATE_CLASS[st],
                        )}
                      >
                        {st ? t(`shared.${st}`) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {status && status.hooks.length > 0 && (
          <div className="rounded-lg border border-primary/35 bg-primary-soft px-3 py-2.5 text-[12px] text-muted-foreground">
            <b className="text-primary">
              {t("shared.hooksTitle", { count: status.hooks.length, account: sourceName })}
            </b>
            {status.hooks.map((h) => (
              <div key={`${h.event} ${h.command}`} className="flex gap-2 font-mono text-[11.5px]">
                <span className="text-faint">{h.event}</span>
                <span className="text-foreground">{h.command}</span>
              </div>
            ))}
            <p className="mt-1">{t("shared.hooksBody", { account: sourceName })}</p>
          </div>
        )}
        {done !== null && (
          <p className="text-[12px] text-green">{t("shared.done", { count: done })}</p>
        )}
        <div className="flex items-center gap-2 text-[12px] text-faint">
          {t("shared.backupNote")}
          <div className="ml-auto flex gap-1.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-[7px] border border-input bg-muted px-3 py-1 text-foreground"
            >
              {t(done === null ? "shared.cancel" : "shared.close")}
            </button>
            <button
              type="button"
              disabled={busy || !changes}
              onClick={() => void copy()}
              className="rounded-[7px] bg-primary px-3 py-1 font-semibold whitespace-nowrap text-primary-foreground disabled:opacity-40"
            >
              {t(busy ? "shared.copying" : "shared.copy", { count: targets.length })}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
