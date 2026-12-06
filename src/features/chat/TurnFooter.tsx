/** The faint line after each turn: cost, time and five-hour limit (missing parts left out). */
import { useTranslation } from "react-i18next";
import { DOT } from "./format";
import type { Item } from "./transcript";

/** One turn's summary line; nothing when the CLI reported none of it. */
export function TurnFooter({ item }: { item: Extract<Item, { kind: "turn" }> }) {
  const { t } = useTranslation();
  const parts = [
    item.costUsd !== null && t("chat.cost", { value: item.costUsd.toFixed(2) }),
    item.durationMs !== null && t("chat.seconds", { value: Math.round(item.durationMs / 1000) }),
    item.fiveHourPct !== null && t("chat.fiveHour", { pct: Math.round(item.fiveHourPct) }),
  ].filter(Boolean);
  if (item.isError) parts.unshift(t("chat.turnFailed"));
  if (!parts.length) return null;
  return (
    <div
      className={
        item.isError ? "font-mono text-[11px] text-red" : "font-mono text-[11px] text-faint"
      }
    >
      {parts.join(DOT)}
    </div>
  );
}
