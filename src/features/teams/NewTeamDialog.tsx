/**
 * New team: the task name, an account and a mode for each built-in role,
 * and automatic hand-over with its round limit. Starting it makes the
 * worktree and the three sessions; nothing is sent yet.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import type { Account, ClientKind, NewTeam, TeamRole } from "../../lib/api";
import { btnGhost, btnPrimary } from "../sync/ui";

const ROLES: TeamRole[] = ["planner", "builder", "reviewer"];

/** The modes each chat CLI offers, as sent to it (`null` = Claude's "Ask before edits"). */
function modes(client: ClientKind): (string | null)[] {
  return client === "open_code" ? ["build", "plan"] : [null, "acceptEdits", "plan"];
}

/** A role's starting mode: the Builder edits, the others only plan. */
function defaultMode(role: TeamRole, client: ClientKind): string | null {
  if (role !== "builder") return "plan";
  return client === "open_code" ? "build" : "acceptEdits";
}

/** Props: the project, the chat-capable accounts, and what Start team does. */
type Props = {
  projectId: string;
  accounts: Account[];
  onCreate: (newTeam: NewTeam) => Promise<boolean>;
  onClose: () => void;
};

/** The New team dialog. */
export function NewTeamDialog({ projectId, accounts, onCreate, onClose }: Props) {
  const { t } = useTranslation();
  const first = accounts[0];
  const [name, setName] = useState("");
  const [picks, setPicks] = useState(() =>
    ROLES.map((role) => ({
      role,
      accountId: first?.id ?? "",
      mode: first ? defaultMode(role, first.client) : null,
    })),
  );
  const [auto, setAuto] = useState(false);
  const [rounds, setRounds] = useState(3);
  const [busy, setBusy] = useState(false);
  const client = (id: string) => accounts.find((a) => a.id === id)?.client ?? "claude";

  /** Picks an account for a role; the mode resets to the role's default for that CLI. */
  const pickAccount = (role: TeamRole, accountId: string) =>
    setPicks((ps) =>
      ps.map((p) =>
        p.role === role ? { role, accountId, mode: defaultMode(role, client(accountId)) } : p,
      ),
    );
  const pickMode = (role: TeamRole, mode: string | null) =>
    setPicks((ps) => ps.map((p) => (p.role === role ? { ...p, mode } : p)));

  const start = async () => {
    setBusy(true);
    const made = await onCreate({
      projectId,
      name: name.trim(),
      agents: picks.map((p) => ({
        role: p.role,
        accountId: p.accountId,
        client: client(p.accountId),
        permissionMode: p.mode,
      })),
      auto,
      maxRounds: rounds,
    });
    setBusy(false);
    if (made) onClose();
  };

  const field =
    "rounded-[6px] border border-input bg-background px-2 py-1 text-[12px] text-foreground";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[520px]">
        <DialogTitle>{t("teams.new.title")}</DialogTitle>
        <DialogDescription>{t("teams.new.body")}</DialogDescription>
        {accounts.length === 0 ? (
          <p className="text-muted-foreground">{t("teams.new.noAccounts")}</p>
        ) : (
          <>
            <label className="mb-3 block">
              <span className="mb-1 block text-[12px] text-muted-foreground">
                {t("teams.new.task")}
              </span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("teams.new.taskPlaceholder")}
                className="w-full rounded-[7px] border border-input bg-background px-2.5 py-1.5 outline-none focus:border-primary"
              />
            </label>
            <div className="mb-3 overflow-hidden rounded-[9px] border border-border">
              {picks.map((p) => {
                const role = t(`teams.roles.${p.role}`);
                return (
                  <div
                    key={p.role}
                    className="grid grid-cols-[82px_1fr_128px] items-center gap-2.5 border-t border-border px-3 py-2 first:border-t-0"
                  >
                    <b className="font-semibold">{role}</b>
                    <select
                      aria-label={t("teams.new.account", { role })}
                      value={p.accountId}
                      onChange={(e) => pickAccount(p.role, e.target.value)}
                      className={field}
                    >
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {t("teams.new.accountOption", {
                            client: t(`clients.${a.client}`),
                            name: a.name,
                          })}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={t("teams.new.mode", { role })}
                      value={p.mode ?? ""}
                      onChange={(e) => pickMode(p.role, e.target.value || null)}
                      className={field}
                    >
                      {modes(client(p.accountId)).map((m) => (
                        <option key={m ?? ""} value={m ?? ""}>
                          {t(`chat.options.${m ?? "ask"}`)}
                        </option>
                      ))}
                    </select>
                    <span className="col-start-2 col-end-4 text-[12px] text-faint">
                      {t(`teams.briefs.${p.role}`)}
                    </span>
                  </div>
                );
              })}
            </div>
            <label className="flex items-center gap-2 pb-3 text-muted-foreground">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              {t("teams.new.auto")}
              <input
                type="number"
                min={1}
                max={10}
                aria-label={t("teams.new.roundsLabel")}
                value={rounds}
                onChange={(e) => setRounds(Math.min(10, Math.max(1, Number(e.target.value) || 1)))}
                className="w-12 rounded-[6px] border border-input bg-background px-1.5 py-0.5 text-foreground"
              />
              {t("teams.new.rounds")}
            </label>
          </>
        )}
        <div className="flex items-center justify-between">
          <span className="text-[12px] text-faint">{t("teams.new.worktree")}</span>
          <div className="flex gap-2">
            <button type="button" className={btnGhost} onClick={onClose}>
              {t("teams.new.cancel")}
            </button>
            <button
              type="button"
              className={btnPrimary}
              disabled={busy || !name.trim() || accounts.length === 0}
              onClick={() => void start()}
            >
              {t("teams.new.start")}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
