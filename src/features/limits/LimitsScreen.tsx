/**
 * The Limits screen: each account's 5-hour and weekly windows with a forecast,
 * totals across accounts, and the API cost equivalent in euros at a rate the
 * user sets. Readings only arrive with chat turns (the CLI reports them then),
 * so every number says how old it is; nothing here switches accounts.
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { usageHistory, type Account, type AccountUsage } from "../../lib/api";
import { cn } from "../../lib/cn";
import { useApp } from "../../stores/app";
import {
  DEFAULT_RATE,
  RATE_KEY,
  parseRate,
  accountUsed,
  barColor,
  roomLeft,
  sinceFor,
  soonest,
  windowState,
  type Period,
  type WindowKey,
  type WindowState,
} from "./math";

const WINDOWS: WindowKey[] = ["five_hour", "seven_day"];
const PERIODS: Period[] = ["today", "week", "month"];

/** "2h 5m", or "3d 4h" past a day. */
function duration(t: TFunction, ms: number): string {
  const h = Math.floor(Math.max(0, ms) / 3_600_000);
  const m = Math.floor((Math.max(0, ms) % 3_600_000) / 60_000);
  return h >= 24
    ? t("limits.durationDays", { d: Math.floor(h / 24), h: h % 24 })
    : t("limits.duration", { h, m });
}

/** "just now", "3 min ago", "2 h ago" or "4 d ago". */
function ago(t: TFunction, ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return t("limits.ago.now");
  if (min < 60) return t("limits.ago.min", { n: min });
  if (min < 1440) return t("limits.ago.hours", { n: Math.floor(min / 60) });
  return t("limits.ago.days", { n: Math.floor(min / 1440) });
}

/** One window's label, bar and forecast line. */
function WindowBar({ k, s, now }: { k: WindowKey; s: WindowState; now: number }) {
  const { t, i18n } = useTranslation();
  if (s.pct == null) return <div />;
  let reset: string | null = null;
  if (s.resetsAt != null) {
    if (s.stale) reset = t("limits.resetAgo", { ago: ago(t, now - s.resetsAt) });
    else if (k === "five_hour") reset = t("limits.resetsIn", { in: duration(t, s.resetsAt - now) });
    else {
      const when = new Intl.DateTimeFormat(i18n.language, {
        weekday: "short",
        hour: "numeric",
        minute: "2-digit",
      }).format(s.resetsAt);
      reset = t("limits.resetsAt", { when });
    }
  }
  const pct = Math.round(s.pct);
  let note: { text: string; tone?: string } | null = null;
  if (s.stale) note = { text: t("limits.stale") };
  else if (pct >= 100) note = { text: t("limits.usedUp"), tone: "text-red" };
  else if (s.likelyOut) note = { text: t("limits.likelyOut"), tone: "text-red" };
  else if (s.runsOutAt != null)
    note = {
      text: t("limits.runsOut", { in: duration(t, s.runsOutAt - now) }),
      tone: "text-primary",
    };
  else if (s.safe) note = { text: t("limits.safe") };
  else if (pct >= 90) note = { text: t("limits.nearly"), tone: "text-red" };
  return (
    <div className="min-w-0">
      <div className="mb-1 flex justify-between gap-2 text-[12px] text-muted-foreground">
        <span>{t(`limits.window.${k}`)}</span>
        <span className="truncate">
          <b className="font-semibold text-foreground tabular-nums">
            {t("limits.percent", { pct })}
          </b>
          {reset && ` · ${reset}`}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-sm bg-input">
        <div
          className={cn("h-full rounded-sm", s.stale ? "bg-faint/40" : barColor(pct))}
          style={{ width: `${Math.min(pct, 100)}%` }}
        />
      </div>
      {note && <div className={cn("mt-1 text-[12px] text-faint", note.tone)}>{note.text}</div>}
    </div>
  );
}

/** One summary tile. */
function Tile({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  tone?: string;
}) {
  return (
    <div className="rounded-[10px] border border-border bg-card px-3.5 py-3">
      <div className="text-[11px] tracking-wide text-faint uppercase">{label}</div>
      <div className={cn("mt-0.5 text-[22px] font-semibold tabular-nums", tone)}>{value}</div>
      <div className="text-[12px] text-muted-foreground">{sub}</div>
    </div>
  );
}

/** The whole screen. */
export function LimitsScreen() {
  const { t, i18n } = useTranslation();
  const accounts = useApp((s) => s.accounts);
  // The app refreshes an account's latest reading after each turn: reload then.
  const latest = useApp((s) => s.usage);
  const [period, setPeriod] = useState<Period>("week");
  const [rateText, setRateText] = useState(() => localStorage.getItem(RATE_KEY) ?? DEFAULT_RATE);
  const [data, setData] = useState<AccountUsage[]>([]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    let live = true;
    usageHistory(sinceFor(period, Date.now()))
      .then((d) => live && setData(d))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [period, latest]);

  const rate = parseRate(rateText);
  const euro = (usd: number) =>
    rate == null
      ? t("limits.none")
      : new Intl.NumberFormat(i18n.language, { style: "currency", currency: "EUR" }).format(
          usd * rate,
        );

  const rows = useMemo(
    () =>
      accounts.map((a) => {
        const u = data.find((d) => d.accountId === a.id);
        const snaps = u?.snapshots ?? [];
        return {
          account: a,
          cost: u?.costUsd ?? 0,
          // Only readings with a percent count: a bare status says nothing to show.
          lastTs:
            [...snaps]
              .reverse()
              .find((s) => s.usage.five_hour_pct != null || s.usage.seven_day_pct != null)?.ts ??
            null,
          windows: Object.fromEntries(
            WINDOWS.map((k) => [k, windowState(snaps, k, now)]),
          ) as Record<WindowKey, WindowState>,
        };
      }),
    [accounts, data, now],
  );
  const claude = rows.filter((r) => r.account.client === "claude");
  const total = rows.reduce((sum, r) => sum + r.cost, 0);
  const known = claude
    .map((r) => accountUsed(WINDOWS.map((k) => r.windows[k].used)))
    .filter((u) => u != null);
  const pairs = claude.flatMap((r) => WINDOWS.map((k) => ({ r, k, s: r.windows[k] })));
  // A window that is (or has likely) run out already comes first.
  const first = soonest(
    pairs.map((p) => ({ ...p, at: p.s.out || p.s.likelyOut ? 0 : p.s.runsOutAt })),
  );
  const reset = soonest(pairs.map((p) => ({ ...p, at: p.s.stale ? null : p.s.resetsAt })));
  const lastTs = Math.max(0, ...rows.map((r) => r.lastTs ?? 0));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b border-border px-6 py-4">
        <h2 className="text-[17px] font-semibold">{t("limits.title")}</h2>
        <span className="text-[12px] text-faint">
          {t("limits.updated")}
          {lastTs > 0 && ` · ${t("limits.lastReading", { ago: ago(t, now - lastTs) })}`}
        </span>
        <label className="ml-auto flex items-center gap-1.5 text-[12px] text-muted-foreground">
          {t("limits.rateLabel")}
          <input
            aria-label={t("limits.rate")}
            value={rateText}
            onChange={(e) => {
              setRateText(e.target.value);
              localStorage.setItem(RATE_KEY, e.target.value);
            }}
            className={cn(
              "w-16 rounded-md border bg-background px-2 py-0.5 font-mono text-foreground",
              rate == null ? "border-red" : "border-input",
            )}
          />
          {t("limits.rate")}
        </label>
        <div
          role="radiogroup"
          aria-label={t("limits.periodLabel")}
          className="flex rounded-lg border border-input p-0.5"
        >
          {PERIODS.map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={p === period}
              onClick={() => setPeriod(p)}
              className={cn(
                "rounded-md px-3 py-0.5 text-[12px]",
                p === period
                  ? "text-foreground shadow-[inset_0_0_0_1.5px_var(--color-primary)]"
                  : "text-muted-foreground",
              )}
            >
              {t(`limits.period.${p}`)}
            </button>
          ))}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-6 py-5">
        <div className="grid grid-cols-4 gap-3">
          <Tile
            label={t("limits.cost")}
            value={euro(total)}
            sub={t("limits.costSub", { period: t(`limits.period.${period}`) })}
          />
          <Tile
            label={t("limits.room")}
            value={
              known.length
                ? `${new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(roomLeft(known))} ${t("limits.roomUnit")}`
                : t("limits.none")
            }
            sub={t("limits.roomSub")}
          />
          {first ? (
            <Tile
              label={t("limits.first")}
              value={first.r.account.name}
              tone="text-primary"
              sub={
                first.s.out
                  ? t("limits.firstUsedUp", { window: t(`limits.window.${first.k}`) })
                  : first.s.likelyOut
                    ? t("limits.firstOut", { window: t(`limits.window.${first.k}`) })
                    : t("limits.firstSub", {
                        window: t(`limits.window.${first.k}`),
                        in: duration(t, (first.at as number) - now),
                      })
              }
            />
          ) : (
            <Tile
              label={t("limits.first")}
              value={t("limits.firstNone")}
              sub={t("limits.firstNoneSub")}
            />
          )}
          <Tile
            label={t("limits.nextReset")}
            value={reset ? duration(t, (reset.at as number) - now) : t("limits.none")}
            sub={
              reset
                ? t("limits.nextResetSub", {
                    name: reset.r.account.name,
                    window: t(`limits.window.${reset.k}`),
                  })
                : ""
            }
          />
        </div>
        <h3 className="text-[12px] font-medium tracking-wide text-faint uppercase">
          {t("limits.accounts")}
        </h3>
        <ul className="flex flex-col gap-2.5">
          {rows.map((r) => (
            <AccountRow
              key={r.account.id}
              account={r.account}
              row={r}
              now={now}
              cost={euro(r.cost)}
            />
          ))}
        </ul>
        <div className="flex gap-4 text-[12px] text-faint">
          <span>{t("limits.legend")}</span>
          <span>{t("limits.legendForecast")}</span>
        </div>
      </div>
    </div>
  );
}

/** One account: who it is, its two windows and its cost for the period. */
function AccountRow({
  account,
  row,
  now,
  cost,
}: {
  account: Account;
  row: { lastTs: number | null; windows: Record<WindowKey, WindowState> };
  now: number;
  cost: string;
}) {
  const { t } = useTranslation();
  const reports = account.client === "claude";
  // OpenCode reports no limits but does report each turn's cost.
  const costs = account.client === "open_code";
  const sub = [t(`clients.${account.client}`), row.lastTs != null && ago(t, now - row.lastTs)]
    .filter(Boolean)
    .join(" · ");
  return (
    <li
      className={cn(
        "grid items-center gap-5 rounded-[10px] border border-border bg-card px-4 py-3.5",
        reports && row.lastTs != null
          ? "grid-cols-[200px_1fr_1fr_110px]"
          : costs
            ? "grid-cols-[200px_1fr_110px]"
            : "grid-cols-[200px_1fr]",
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className="h-2.5 w-2.5 flex-none rounded-full"
          style={{ background: account.color }}
        />
        <div className="min-w-0">
          <div className="truncate font-semibold">{account.name}</div>
          <div className="text-[11px] text-faint">{sub}</div>
        </div>
      </div>
      {!reports ? (
        <>
          <p className="text-[12px] text-faint">{t("limits.notReported")}</p>
          {costs && (
            <div className="text-right">
              <b className="text-[14px] tabular-nums">{cost}</b>
            </div>
          )}
        </>
      ) : row.lastTs == null ? (
        <p className="text-[12px] text-faint">{t("limits.noReadings")}</p>
      ) : (
        <>
          {WINDOWS.map((k) => (
            <WindowBar key={k} k={k} s={row.windows[k]} now={now} />
          ))}
          <div className="text-right">
            <b className="text-[14px] tabular-nums">{cost}</b>
          </div>
        </>
      )}
    </li>
  );
}
