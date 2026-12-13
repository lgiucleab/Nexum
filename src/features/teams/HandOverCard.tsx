/**
 * The card under a team agent's last reply: what it will pass on and to
 * whom, with Send, Edit, Another agent and Dismiss. The Builder's hand-over
 * also carries the worktree's changes, added when it is sent.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { HandOver, Team, TeamRole } from "../../lib/api";

const ROLES: TeamRole[] = ["planner", "builder", "reviewer"];

/** Props: the pending hand-over, its team, and what the buttons do. */
type Props = {
  handOver: HandOver;
  team: Team;
  /** `to` and `text` are given only when the owner changed them. */
  onSend: (to?: TeamRole, text?: string) => void;
  onDismiss: () => void;
};

/** One pending hand-over. */
export function HandOverCard({ handOver, team, onSend, onDismiss }: Props) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(handOver.text);
  const role = (r: TeamRole) => t(`teams.roles.${r}`);

  /** Sends with the edited text, if it was changed, then leaves editing. */
  const send = (to?: TeamRole) => {
    const text = editing && draft !== handOver.text ? draft : undefined;
    setEditing(false);
    setDraft(handOver.text);
    onSend(to, text);
  };

  const btn = "rounded-[7px] border border-input bg-muted px-2.5 py-1 text-[12px] text-foreground";
  return (
    <div className="mx-[18px] mb-2.5 rounded-[10px] border border-primary bg-primary-soft px-3 py-2.5">
      <div className="mb-1.5 flex items-center gap-2 font-semibold">
        <span className="flex-1">{t("teams.card.sendTo", { role: role(handOver.to) })}</span>
        {handOver.to === "reviewer" && (
          <span className="text-[11.5px] font-normal text-faint">
            {t("teams.card.round", { n: team.reviews + 1, max: team.maxRounds })}
          </span>
        )}
      </div>
      {editing ? (
        <textarea
          aria-label={t("teams.card.text")}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={5}
          className="mb-1.5 w-full rounded-[7px] border border-border bg-background px-2 py-1.5 text-[12.5px] text-foreground outline-none focus:border-attention"
        />
      ) : (
        <p className="mb-1.5 line-clamp-4 rounded-[7px] border border-border bg-background px-2 py-1.5 text-[12.5px] whitespace-pre-wrap text-muted-foreground">
          {handOver.text}
        </p>
      )}
      {handOver.withDiff && (
        <p className="mb-2 text-[11.5px] text-muted-foreground">{t("teams.card.withDiff")}</p>
      )}
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => send()}
          className="rounded-[7px] bg-primary px-2.5 py-1 text-[12px] font-semibold text-primary-foreground"
        >
          {t("teams.card.send")}
        </button>
        <button type="button" className={btn} onClick={() => setEditing(!editing)}>
          {t(editing ? "teams.card.done" : "teams.card.edit")}
        </button>
        <select
          aria-label={t("teams.card.other")}
          value=""
          onChange={(e) => e.target.value && send(e.target.value as TeamRole)}
          className={btn}
        >
          <option value="">{t("teams.card.other")}</option>
          {ROLES.filter((r) => r !== handOver.from && r !== handOver.to).map((r) => (
            <option key={r} value={r}>
              {t("teams.card.sendTo", { role: role(r) })}
            </option>
          ))}
        </select>
        <button type="button" className={btn} onClick={onDismiss}>
          {t("teams.card.dismiss")}
        </button>
      </div>
    </div>
  );
}
