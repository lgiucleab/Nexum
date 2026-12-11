/**
 * New team: the task name, an account and a mode for each built-in role,
 * and automatic hand-over with its round limit. Starting it makes the
 * worktree and the three sessions; nothing is sent yet. Opened from a chat's
 * Ultracode stop, it comes preset to that chat's account, with automatic
 * hand-over on, and the chat's conversation briefs the Planner.
 */
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import { effortToCli } from "../chat/effort";
import type { Account, ClientKind, NewTeam, TeamRole } from "../../lib/api";

/** Select item value standing for "default mode" (Radix Select forbids empty values). */
const DEFAULT_MODE = "__default";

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
  /** Turning a chat into a team: its account for every role, and the chat that briefs the Planner. */
  preset?: { accountId: string; client: ClientKind; briefFrom: string };
  /** The project can't have a worktree (no git repository or no commit): Start is disabled. */
  noRepo?: boolean;
  onCreate: (newTeam: NewTeam) => Promise<boolean>;
  onClose: () => void;
};

/** The New team dialog. */
export function NewTeamDialog({ projectId, accounts, preset, noRepo, onCreate, onClose }: Props) {
  const { t } = useTranslation();
  const first = preset ? { id: preset.accountId, client: preset.client } : accounts[0];
  const [name, setName] = useState("");
  const [picks, setPicks] = useState(() =>
    ROLES.map((role) => ({
      role,
      accountId: first?.id ?? "",
      mode: first ? defaultMode(role, first.client) : null,
    })),
  );
  const [auto, setAuto] = useState(!!preset);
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
      ...(preset && {
        effort: effortToCli(preset.client, "ultracode"),
        briefFrom: preset.briefFrom,
      }),
    });
    setBusy(false);
    if (made) onClose();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[520px]">
        <DialogTitle>{t(preset ? "teams.new.fromChat" : "teams.new.title")}</DialogTitle>
        <DialogDescription>{t("teams.new.body")}</DialogDescription>
        {accounts.length === 0 ? (
          <p className="text-muted-foreground">{t("teams.new.noAccounts")}</p>
        ) : (
          <>
            <label className="mb-3 block">
              <span className="mb-1 block text-[12px] text-muted-foreground">
                {t("teams.new.task")}
              </span>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("teams.new.taskPlaceholder")}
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
                    <Select value={p.accountId} onValueChange={(v) => pickAccount(p.role, v)}>
                      <SelectTrigger
                        size="sm"
                        className="w-full"
                        aria-label={t("teams.new.account", { role })}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {accounts.map((a) => (
                          <SelectItem key={a.id} value={a.id}>
                            {t("teams.new.accountOption", {
                              client: t(`clients.${a.client}`),
                              name: a.name,
                            })}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {/* Radix Select forbids empty item values, so the default mode (null) maps to a sentinel. */}
                    <Select
                      value={p.mode ?? DEFAULT_MODE}
                      onValueChange={(v) => pickMode(p.role, v === DEFAULT_MODE ? null : v)}
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-full"
                        aria-label={t("teams.new.mode", { role })}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {modes(client(p.accountId)).map((m) => (
                          <SelectItem key={m ?? DEFAULT_MODE} value={m ?? DEFAULT_MODE}>
                            {t(`chat.options.${m ?? "ask"}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <span className="col-start-2 col-end-4 text-[12px] text-faint">
                      {t(`teams.briefs.${p.role}`)}
                    </span>
                  </div>
                );
              })}
            </div>
            <label className="flex items-center gap-2 pb-3 text-muted-foreground">
              <Switch size="sm" checked={auto} onCheckedChange={setAuto} />
              {t("teams.new.auto")}
              <Input
                type="number"
                min={1}
                max={10}
                aria-label={t("teams.new.roundsLabel")}
                value={rounds}
                onChange={(e) => setRounds(Math.min(10, Math.max(1, Number(e.target.value) || 1)))}
                className="h-7 w-14 px-1.5"
              />
              {t("teams.new.rounds")}
            </label>
          </>
        )}
        <div className="flex items-center justify-between">
          <span className={noRepo ? "text-[12px] text-red" : "text-[12px] text-faint"}>
            {t(noRepo ? "teams.new.needsGit" : "teams.new.worktree")}
          </span>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t("teams.new.cancel")}
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={busy || noRepo || !name.trim() || accounts.length === 0}
              onClick={() => void start()}
            >
              {t("teams.new.start")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
