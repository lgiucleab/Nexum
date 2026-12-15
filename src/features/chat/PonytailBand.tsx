/**
 * The ponytail plugin's band above the composer of a Claude chat: its level,
 * cost, tokens, agent time, reuse, open callers and tests, read from
 * ponytail's own ledger (it draws its band only on Claude Code's screens).
 * Details by default, one line when compact; all on one row that shrinks to fit.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import * as api from "../../lib/api";
import { cn } from "../../lib/utils";
import { money } from "../../lib/numbers";

const LEVELS = ["off", "lite", "full", "ultra"] as const;
const COMPACT_KEY = "nexum.ponytailCompact";
/** How many past turns the cost chart shows. */
const BARS = 12;

/** `48s`, `14m 06s` or `9h 8m`. */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** Ponytail's English test label in the interface language; null when no test ran. */
export function testsText(tests: string, t: TFunction): { text: string; ok: boolean } | null {
  const m = /^(\d*)\s*(passed|failed)$/.exec(tests.trim());
  if (m)
    return { text: t(`ponytail.${m[2]}`, { count: Number(m[1] || 0) }), ok: m[2] === "passed" };
  if (tests.trim() === "stale") return { text: t("ponytail.stale"), ok: false };
  return null;
}

/** The band as a Markdown table, for Copy. */
export function bandMarkdown(b: api.PonytailBand, t: TFunction, lang: string): string {
  const tests = testsText(b.tests, t);
  const rows = [
    [t("ponytail.cost"), money(b.costUsd, "USD", lang)],
    [t("ponytail.tokens"), new Intl.NumberFormat(lang).format(b.tokensTotal)],
    [t("ponytail.turns", { count: b.turns }), ""],
    [t("ponytail.agentTime"), duration(b.agentMinutes * 60000)],
    [t("ponytail.reuse"), b.reusePct === null ? "–" : `${b.reusePct}%`],
    [t("ponytail.used", { used: b.reused, created: b.created }), ""],
    [t("ponytail.callers"), String(b.callersOpen)],
    [t("ponytail.tests"), tests?.text ?? t("ponytail.notRun")],
    [t("ponytail.level"), b.level ?? "–"],
  ];
  return ["| | |", "|---|---|", ...rows.map(([k, v]) => `| ${k} | ${v} |`)].join("\n");
}

interface Props {
  sessionId: string;
  /** A reply is running: the buttons that send wait, and the numbers reload when it ends. */
  running: boolean;
  /** This chat's cost per turn, oldest first (Nexum's own turn footers). */
  turnCosts: number[];
  onSend: (text: string) => void;
}

/** One number with its label and a small second line. */
function Col({
  label,
  value,
  sub,
  tone,
  children,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "warn" | "ok" | "bad";
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-auto items-start gap-1.5 border-l border-border px-[clamp(4px,1.4cqi,14px)] first:border-l-0 first:pl-0.5">
      <div className="min-w-0">
        <div className="text-[clamp(9.5px,1.6cqi,12px)] whitespace-nowrap text-muted-foreground">
          {label}
        </div>
        <div
          className={cn(
            "my-px text-[clamp(11.5px,2.1cqi,15px)] font-semibold whitespace-nowrap tabular-nums",
            tone === "warn" && "text-caution",
            tone === "ok" && "text-green",
            tone === "bad" && "text-red",
          )}
        >
          {value}
        </div>
        {sub && (
          // Too narrow for second lines: they hide rather than cut any text.
          <div className="truncate text-[clamp(9.5px,1.6cqi,12px)] text-muted-foreground @max-[540px]:hidden">
            {sub}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

/** The band, or nothing when ponytail is not running in this chat. */
export function PonytailBand({ sessionId, running, turnCosts, onSend }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [band, setBand] = useState<api.PonytailBand | null>(null);
  const [compact, setCompact] = useState(() => localStorage.getItem(COMPACT_KEY) === "1");

  // Reload when the chat changes and after each reply (ponytail writes its row at turn end).
  useEffect(() => {
    if (running) return;
    let live = true;
    void api.ponytailBand(sessionId).then(
      (b) => live && setBand(b),
      () => live && setBand(null),
    );
    return () => {
      live = false;
    };
  }, [sessionId, running]);

  if (!band) return null;

  const toggle = () => {
    localStorage.setItem(COMPACT_KEY, compact ? "0" : "1");
    setCompact(!compact);
  };
  const usd = (v: number) => money(v, "USD", lang);
  const last = turnCosts[turnCosts.length - 1] as number | undefined;
  const per = (v: number) => (band.turns > 0 ? v / band.turns : 0);
  const tokens = new Intl.NumberFormat(lang, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(band.tokensTotal);
  const time = duration(band.agentMinutes * 60000);
  const tests = testsText(band.tests, t);
  const reuse = band.reusePct !== null ? t("ponytail.pct", { pct: band.reusePct }) : null;
  const bars = turnCosts.slice(-BARS);
  const top = Math.max(...bars, 0);
  const btn =
    "rounded-lg px-[clamp(4px,1.2cqi,9px)] py-1 text-foreground hover:bg-muted disabled:opacity-40 disabled:hover:bg-transparent";
  const actions = [
    { key: "review", run: () => onSend("/ponytail:ponytail-review"), sends: true },
    { key: "audit", run: () => onSend("/ponytail:ponytail-audit"), sends: true },
    { key: "board", run: () => void api.ponytailBoard(), sends: false },
  ];

  return (
    <div
      data-testid="ponytail-band"
      className="@container mx-auto mb-2 w-[calc(100%-36px)] max-w-[760px] rounded-2xl bg-bubble px-3 pt-2.5 pb-3"
    >
      {compact ? (
        <div className="flex items-center gap-[clamp(6px,1.6cqi,14px)] text-[clamp(11px,1.8cqi,13px)] whitespace-nowrap">
          <span className="flex min-w-0 items-center gap-[clamp(6px,1.6cqi,14px)] overflow-hidden">
            <button type="button" onClick={toggle} className="flex items-center gap-1.5">
              <span className="size-[7px] rounded-full bg-foreground" />
              {band.level ?? "–"}
            </button>
            <span>{usd(band.costUsd)}</span>
            {last !== undefined && (
              <span className="text-muted-foreground @max-[540px]:hidden">
                {t("ponytail.last", { cost: usd(last) })}
              </span>
            )}
            <span className="text-muted-foreground @max-[540px]:hidden">{time}</span>
            {reuse && <span>{t("ponytail.reuseInline", { pct: reuse })}</span>}
            {band.callersOpen > 0 && (
              <span className="text-caution">
                {t("ponytail.callersOpen", { count: band.callersOpen })}
              </span>
            )}
            {tests && (
              <span className={tests.ok ? "text-green" : "text-red"}>
                {tests.ok ? "✓" : "✗"} {tests.text}
              </span>
            )}
          </span>
          <span className="ml-auto flex">
            {actions.map((a) => (
              <button
                key={a.key}
                type="button"
                className={btn}
                disabled={a.sends && running}
                onClick={a.run}
              >
                {t(`ponytail.${a.key}`)}
              </button>
            ))}
            <button type="button" className={btn} onClick={toggle}>
              {t("ponytail.details")}
            </button>
          </span>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-[clamp(0px,0.6cqi,4px)] text-[clamp(12px,1.9cqi,14px)] whitespace-nowrap">
            {LEVELS.map((l) => (
              <button
                key={l}
                type="button"
                aria-pressed={band.level === l}
                disabled={running}
                onClick={() => band.level !== l && onSend(`/ponytail:ponytail ${l}`)}
                className={cn(
                  "rounded-[9px] px-[clamp(6px,1.5cqi,11px)] py-1 disabled:cursor-default",
                  band.level === l
                    ? "bg-foreground font-medium text-background"
                    : "text-faint hover:text-foreground",
                )}
              >
                {l}
              </button>
            ))}
            <span className="max-w-[18px] min-w-1.5 flex-1" />
            <button
              type="button"
              className={btn}
              onClick={() => void navigator.clipboard.writeText(bandMarkdown(band, t, lang))}
            >
              {t("ponytail.copy")}
            </button>
            {actions.map((a) => (
              <button
                key={a.key}
                type="button"
                className={btn}
                disabled={a.sends && running}
                onClick={a.run}
              >
                {t(`ponytail.${a.key}`)}
              </button>
            ))}
            <button type="button" className={btn} onClick={toggle}>
              {t("ponytail.compact")}
            </button>
          </div>
          <div className="mt-2 flex border-t border-border pt-2.5">
            <Col
              label={t("ponytail.cost")}
              value={usd(band.costUsd)}
              sub={[
                last !== undefined && t("ponytail.last", { cost: usd(last) }),
                `⌀ ${usd(per(band.costUsd))}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              {bars.length > 1 && top > 0 && (
                <div
                  aria-hidden
                  className="mt-3.5 ml-auto flex h-4 flex-none items-end gap-px @max-[540px]:hidden"
                >
                  {bars.map((c, i) => (
                    <i
                      key={i}
                      className="w-[3px] rounded-[1px] bg-faint"
                      style={{ height: `${Math.max(8, (c / top) * 100)}%` }}
                    />
                  ))}
                </div>
              )}
            </Col>
            <Col
              label={t("ponytail.tokens")}
              value={tokens}
              sub={t("ponytail.turns", { count: band.turns })}
            />
            <Col
              label={t("ponytail.agentTime")}
              value={time}
              sub={t("ponytail.perTurn", { time: duration(per(band.agentMinutes) * 60000) })}
            />
            {reuse && (
              <Col
                label={t("ponytail.reuse")}
                value={reuse}
                sub={t("ponytail.used", { used: band.reused, created: band.created })}
              />
            )}
            {band.callersOpen > 0 && (
              <Col
                label={t("ponytail.callers")}
                value={t("ponytail.open", { count: band.callersOpen })}
                sub={t("ponytail.inCli")}
                tone="warn"
              />
            )}
            {tests && (
              <Col
                label={t("ponytail.tests")}
                value={tests.text}
                sub={t("ponytail.afterChange")}
                tone={tests.ok ? "ok" : "bad"}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
