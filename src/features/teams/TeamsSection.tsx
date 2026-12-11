/**
 * A project's Teams part of the sidebar: the heading with "New team", then
 * each active team with its three agents and who needs the owner.
 */
import { useTranslation } from "react-i18next";
import { ClientBadge } from "../../components/ClientBadge";
import { PlusIcon } from "../../components/icons";
import type { Account, Session, Team, TeamRole } from "../../lib/api";
import { cn } from "../../lib/cn";

/** What an agent is doing, as the sidebar shows it. */
export type AgentState = "handOver" | "waiting" | "working" | "idle";

/** The ids of every session that plays a role in one of `teams`. */
export function teamSessionIds(teams: Team[]): Set<string> {
  return new Set(teams.flatMap((t) => t.agents.map((a) => a.sessionId)));
}

/** An agent's state: a pending hand-over first, then a permission question, then running. */
export function agentState(
  team: Team,
  role: TeamRole,
  session: Session | undefined,
  needs: boolean,
): AgentState {
  if (team.handovers.some((h) => h.from === role)) return "handOver";
  if (needs) return "waiting";
  return session?.status === "running" ? "working" : "idle";
}

/** Props: the project's teams and what the rows need to show their state. */
type Props = {
  teams: Team[];
  sessions: Session[];
  accounts: Account[];
  /** Sessions with an open permission question. */
  needs: Set<string>;
  onNew: () => void;
  onOpenTeam: (team: Team) => void;
  onOpenAgent: (sessionId: string) => void;
};

/** The Teams heading and the team rows. */
export function TeamsSection({
  teams,
  sessions,
  accounts,
  needs,
  onNew,
  onOpenTeam,
  onOpenAgent,
}: Props) {
  const { t } = useTranslation();
  return (
    <>
      <div className="flex items-center px-3.5 pt-2.5 pb-1 text-[11px] text-faint">
        <span className="flex-1">{t("teams.title")}</span>
        <button
          type="button"
          onClick={onNew}
          aria-label={t("teams.add")}
          title={t("teams.add")}
          className="rounded p-0.5 hover:bg-muted hover:text-foreground"
        >
          <PlusIcon width="11" height="11" />
        </button>
      </div>
      {teams.map((team) => {
        const states = team.agents.map((a) =>
          agentState(
            team,
            a.role,
            sessions.find((s) => s.id === a.sessionId),
            needs.has(a.sessionId),
          ),
        );
        const summary = states.some((s) => s === "handOver" || s === "waiting")
          ? "waitingForYou"
          : states.includes("working")
            ? "working"
            : "idle";
        return (
          <div key={team.id}>
            <button
              type="button"
              onClick={() => onOpenTeam(team)}
              className="mx-2 my-px flex w-[calc(100%-16px)] items-center gap-2 rounded-[7px] bg-muted px-2 py-1 text-left font-medium"
            >
              <span className="flex-1 truncate">{team.name}</span>
              <span
                className={cn(
                  "text-[11px] font-normal",
                  summary === "waitingForYou"
                    ? "text-primary"
                    : summary === "working"
                      ? "text-green"
                      : "text-faint",
                )}
              >
                {t(`teams.state.${summary}`)}
              </span>
            </button>
            {team.agents.map((a, i) => {
              const session = sessions.find((s) => s.id === a.sessionId);
              const account = accounts.find((x) => x.id === session?.accountId);
              const state = states[i];
              return (
                <button
                  key={a.role}
                  type="button"
                  onClick={() => onOpenAgent(a.sessionId)}
                  className="flex w-full items-center gap-2 py-0.5 pr-4 pl-7 text-left text-muted-foreground hover:text-foreground"
                >
                  {session && (
                    <ClientBadge
                      client={session.client}
                      color={account?.color ?? "#888"}
                      size={16}
                    />
                  )}
                  <span className="flex-1 truncate text-foreground">
                    {t(`teams.roles.${a.role}`)}
                  </span>
                  <span
                    className={cn(
                      "text-[11px]",
                      state === "handOver" || state === "waiting"
                        ? "text-primary"
                        : state === "working"
                          ? "text-green"
                          : "text-faint",
                    )}
                  >
                    {t(`teams.state.${state}`)}
                  </span>
                </button>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
