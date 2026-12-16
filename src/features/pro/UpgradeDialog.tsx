/**
 * The Upgrade window, opened from the profile menu: a Monthly / Annual switch
 * and two plan cards, Free and Pro. Pro's button opens Stripe's checkout in a
 * small Nexum window and then waits for the plan to turn Pro; when the account
 * already has Pro, the card shows the plan's state and "Manage subscription".
 */
import type { TFunction } from "i18next";
import { CheckIcon, LaptopIcon, LoaderCircleIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { NexumMark } from "../../components/NexumMark";
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "../../components/ui/dialog";
import type { Plan } from "../../lib/api";
import { cn } from "../../lib/utils";
import { usePro } from "../../stores/pro";
import { useSync } from "../../stores/sync";

/** Pro's prices in USD; Stripe shows the buyer's own currency at checkout. */
const MONTHLY = 8;
const YEARLY = 80;

/** `n` US dollars in the interface language's number format. */
const usd = (n: number, lang: string) =>
  new Intl.NumberFormat(lang, { style: "currency", currency: "USD" }).format(n);

/** A date from the server, in the interface language. */
const day = (iso: string, lang: string) =>
  new Date(iso).toLocaleDateString(lang, { day: "numeric", month: "short", year: "numeric" });

/** One line on the state of a Pro plan (trial end, renewal, cancellation), or null without Pro. */
export function planLine(plan: Plan | null, t: TFunction, lang: string): string | null {
  if (!plan?.pro) return null;
  if (plan.endsAt) return t("pro.line.ends", { date: day(plan.endsAt, lang) });
  if (plan.status === "past_due") return t("pro.line.pastDue");
  if (plan.trialEndsAt) return t("pro.line.trial", { date: day(plan.trialEndsAt, lang) });
  if (plan.renewsAt) return t("pro.line.renews", { date: day(plan.renewsAt, lang) });
  return t("pro.line.active");
}

/** The window; mounted once in the shell. */
export function UpgradeDialog() {
  const { t } = useTranslation();
  const open = usePro((s) => s.open);
  const hide = usePro((s) => s.hide);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && hide()}>
      <DialogContent
        className="max-h-[90vh] w-[860px] overflow-y-auto p-0"
        aria-describedby={undefined}
      >
        <DialogTitle className="border-b border-border px-6 py-4 text-[16px] font-medium">
          {t("pro.title")}
        </DialogTitle>
        <Plans />
      </DialogContent>
    </Dialog>
  );
}

/** A check-marked feature list. */
function Features({ items }: { items: string[] }) {
  return (
    <ul className="flex flex-col gap-1.5 text-[14px] text-muted-foreground">
      {items.map((f) => (
        <li key={f} className="flex gap-2">
          <CheckIcon aria-hidden size={16} className="mt-0.5 flex-none text-faint" />
          {f}
        </li>
      ))}
    </ul>
  );
}

/** The switch and the two cards. */
function Plans() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [period, setPeriod] = useState<"monthly" | "yearly">("yearly");
  const pro = usePro();
  const signedIn = useSync((s) => !!s.status?.signedIn);
  const plan = pro.plan;
  const isPro = !!plan?.pro;
  const card = "flex flex-col rounded-xl border border-border bg-background";
  const top = "flex min-h-[300px] flex-col gap-1 border-b border-border p-6";
  return (
    <div className="flex flex-col items-center gap-5 px-8 pt-6 pb-8">
      <h2 className="text-center text-[28px] font-medium">{t("pro.heading")}</h2>
      {!isPro && (
        <div role="group" className="flex gap-0.5 rounded-lg bg-muted p-0.5">
          {(["monthly", "yearly"] as const).map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={period === p}
              onClick={() => setPeriod(p)}
              className={cn(
                "rounded-md px-3.5 py-1.5 text-[14px] text-muted-foreground",
                period === p && "bg-background text-foreground shadow-sm",
              )}
            >
              {p === "monthly" ? t("pro.monthly") : t("pro.annual")}
              {p === "yearly" && (
                <span className="ml-1.5 text-[12px] text-green">{t("pro.save")}</span>
              )}
            </button>
          ))}
        </div>
      )}
      <div className="grid w-full max-w-[820px] grid-cols-1 gap-4 md:grid-cols-2">
        <section className={card} aria-label={t("pro.free.name")}>
          <div className={top}>
            <LaptopIcon aria-hidden size={40} strokeWidth={1.5} className="text-muted-foreground" />
            <h3 className="mt-3 text-[20px] font-medium">{t("pro.free.name")}</h3>
            <p className="text-muted-foreground">{t("pro.free.tagline")}</p>
            <p className="mt-5 text-[34px]">{usd(0, lang)}</p>
            <p className="text-[12.5px] text-faint">{t("pro.free.forever")}</p>
            <div className="flex-1" />
            {!isPro && (
              <Button type="button" variant="secondary" disabled className="mt-4 w-full">
                {t("pro.current")}
              </Button>
            )}
          </div>
          <div className="p-6">
            <Features items={t("pro.free.features", { returnObjects: true }) as string[]} />
          </div>
        </section>

        <section className={card} aria-label={t("pro.name")}>
          <div className={top}>
            <NexumMark size={40} />
            <h3 className="mt-3 text-[20px] font-medium">{t("pro.name")}</h3>
            <p className="text-muted-foreground">{t("pro.tagline")}</p>
            <p className="mt-5 text-[34px]">
              {usd(period === "yearly" ? Math.round((YEARLY / 12) * 100) / 100 : MONTHLY, lang)}
            </p>
            <p className="text-[12.5px] leading-snug text-faint">
              {t("pro.joined", {
                a: t("pro.perMonth"),
                b:
                  period === "yearly"
                    ? t("pro.billedYearly", { price: usd(YEARLY, lang) })
                    : t("pro.billedMonthly"),
              })}
              <br />
              {t("pro.localCurrency")}
            </p>
            <div className="flex-1" />
            <ProAction period={period} signedIn={signedIn} />
          </div>
          <div className="flex flex-col gap-2 p-6">
            <p className="text-[14px]">{t("pro.plus")}</p>
            <Features items={t("pro.features", { returnObjects: true }) as string[]} />
          </div>
        </section>
      </div>
      <p className="text-center text-[12.5px] text-faint">{t("pro.footnote")}</p>
    </div>
  );
}

/** The Pro card's bottom: the plan when Pro, the wait, or the buy button. */
function ProAction({ period, signedIn }: { period: "monthly" | "yearly"; signedIn: boolean }) {
  const { t, i18n } = useTranslation();
  const pro = usePro();
  const plan = pro.plan;
  if (plan?.pro)
    return (
      <div className="mt-4 flex flex-col gap-2">
        {pro.welcomed && <p className="text-[13.5px] text-green">{t("pro.welcome")}</p>}
        <p className="text-[13.5px]">
          {t("pro.joined", { a: t("pro.current"), b: planLine(plan, t, i18n.language) })}
        </p>
        <Button
          type="button"
          variant="secondary"
          disabled={pro.busy}
          onClick={() => void pro.manage()}
        >
          {t("pro.manage")}
        </Button>
      </div>
    );
  if (pro.waiting)
    return (
      <div className="mt-4 flex items-center gap-3 rounded-lg border border-border p-3">
        <LoaderCircleIcon aria-hidden size={18} className="flex-none animate-spin text-primary" />
        <div className="flex-1">
          <p className="text-[14px]">{t("pro.waiting")}</p>
          <p className="text-[12.5px] text-faint">{t("pro.waitingBody")}</p>
        </div>
        <Button type="button" variant="ghost" onClick={pro.stopWaiting}>
          {t("pro.cancel")}
        </Button>
      </div>
    );
  return (
    <div className="mt-4 flex flex-col gap-2">
      <Button
        type="button"
        variant="default"
        disabled={!signedIn || pro.busy}
        onClick={() => void pro.buy(period)}
      >
        {/* Only a first subscription gets the trial (the server decides the same way). */}
        {plan?.status ? t("pro.subscribe") : t("pro.trial")}
      </Button>
      <p className="text-center text-[12.5px] text-faint">
        {signedIn ? t("pro.noCommitment") : t("pro.signInFirst")}
      </p>
    </div>
  );
}
