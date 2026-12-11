/**
 * The right panel's Agent tab: a read-only summary of the focused session
 * (account, model, effort, permissions, branch), its context use, turns,
 * cost and edited files, the account's limits, and the tools it used.
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ClientBadge } from "../../components/ClientBadge";
import { contextUse } from "../chat/transcript";
import { cn } from "../../lib/cn";
import { money, percent } from "../../lib/numbers";
import { DEFAULT_RATE, RATE_KEY, barColor, parseRate } from "../limits/math";
import { findSession, panelTarget, targetKey, useApp } from "../../stores/app";
import { sessionStats } from "./stats";

/** A small section with a heading. */
function Section(p: { title: string; children: React.ReactNode; last?: boolean }) {
  return (
    <section className={p.last ? "px-3.5 py-2.5" : "border-b border-border px-3.5 py-2.5"}>
      <h4 className="mb-1.5 text-[11px] font-medium tracking-[.06em] text-faint uppercase">
        {p.title}
      </h4>
      {p.children}
    </section>
  );
}

/** A label and its value on one line. */
function Row(p: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-3 py-px text-[12.5px]">
      <span className="text-muted-foreground">{p.label}</span>
      <span className={cn("truncate", p.mono && "font-mono")}>{p.value}</span>
    </div>
  );
}

/** A thin amber bar filled to `pct` (0–100). */
function Bar({ pct }: { pct: number }) {
  return (
    <div className="my-[3px] h-[5px] overflow-hidden rounded-[3px] bg-input">
      <i
        className={cn("block h-full", barColor(pct))}
        style={{ width: `${Math.min(100, pct)}%` }}
      />
    </div>
  );
}

/** 50000 → "50k". */
const kTokens = (n: number) => `${Math.round(n / 1000)}k`;

/** The tab, for the focused session; an empty state otherwise. */
export function AgentTab() {
  const { t, i18n } = useTranslation();
  const sessionId = useApp((s) => {
    const target = panelTarget(s);
    return target && "sessionId" in target ? target.sessionId : null;
  });
  const session = useApp((s) => (sessionId ? findSession(s, sessionId) : undefined));
  const account = useApp((s) => s.accounts.find((a) => a.id === session?.accountId));
  const events = useApp((s) => (sessionId ? s.events[sessionId] : undefined));
  const usage = useApp((s) => (session ? s.usage[session.accountId]?.usage : undefined));
  const gitBranch = useApp((s) => {
    const st = sessionId ? s.git[targetKey({ sessionId })] : null;
    return st && st !== "loading" ? st.branch : null;
  });
  const stats = useMemo(() => sessionStats(events ?? []), [events]);

  if (!session) return <p className="px-3.5 py-2 text-[12px] text-faint">{t("agent.empty")}</p>;

  const last = [...(events ?? [])].reverse().find((e) => e.event.type === "turn_end")?.event;
  const used = contextUse(events ?? []);
  const rate = parseRate(localStorage.getItem(RATE_KEY) ?? DEFAULT_RATE) ?? Number(DEFAULT_RATE);
  const option = (v: string) => t(`chat.options.${v}`);
  const limits = (
    [
      ["fiveHour", usage?.five_hour_pct],
      ["weekly", usage?.seven_day_pct],
    ] as const
  ).filter((w): w is readonly ["fiveHour" | "weekly", number] => w[1] != null);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <Section title={t("agent.session")}>
        {account && (
          <div className="mb-1 flex items-center gap-2 text-[13px] font-medium">
            <ClientBadge client={account.client} color={account.color} size={16} />
            {account.name}
          </div>
        )}
        <Row
          label={t("chat.options.model")}
          value={stats.model ?? option(session.model ?? "defaultModel")}
        />
        <Row
          label={t("chat.options.effort")}
          value={session.effort ? option(session.effort) : t("agent.default")}
        />
        <Row label={t("chat.options.mode")} value={option(session.permissionMode ?? "ask")} />
        <Row label={t("agent.branch")} value={session.branch ?? gitBranch ?? "—"} mono />
      </Section>
      <Section title={t("agent.context")}>
        {used != null && last?.type === "turn_end" && last.context_tokens && last.context_window ? (
          <>
            <Bar pct={used * 100} />
            <p className="text-[11.5px] text-faint">
              {t("agent.contextValue", {
                used: kTokens(last.context_tokens),
                total: kTokens(last.context_window),
                pct: Math.round(used * 100),
              })}
            </p>
          </>
        ) : (
          <p className="text-[11.5px] text-faint">{t("agent.noContext")}</p>
        )}
      </Section>
      <Section title={t("agent.thisSession")}>
        <Row label={t("agent.turns")} value={stats.turns} />
        <Row
          label={t("agent.cost")}
          value={
            stats.costUsd == null
              ? "—"
              : `${money(stats.costUsd, "USD", i18n.language)} · ${money(stats.costUsd * rate, "EUR", i18n.language)}`
          }
        />
        <Row label={t("agent.files")} value={stats.files} />
      </Section>
      <Section title={t("agent.limits")}>
        {limits.length ? (
          limits.map(([k, pct]) => (
            <div key={k}>
              <Row label={t(`agent.${k}`)} value={percent(pct, i18n.language)} />
              <Bar pct={pct} />
            </div>
          ))
        ) : (
          <p className="text-[11.5px] text-faint">{t("agent.noLimits")}</p>
        )}
      </Section>
      <Section title={t("agent.tools")} last>
        {stats.tools.length ? (
          <div className="flex flex-wrap gap-[5px]">
            {stats.tools.map(([name, n]) => (
              <span key={name} className="rounded-[5px] bg-muted px-[7px] text-[11.5px]">
                {name}
                <b className="ml-[3px] font-normal text-faint">{n}</b>
              </span>
            ))}
          </div>
        ) : (
          <p className="text-[11.5px] text-faint">{t("agent.noTools")}</p>
        )}
      </Section>
    </div>
  );
}
