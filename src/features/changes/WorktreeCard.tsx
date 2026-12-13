/**
 * The card at the bottom of the Changes tab: for a session in its own
 * worktree, where it works and a way to delete it; for a session sharing the
 * project folder with another active one, a warning. Nothing otherwise.
 * `useLanding` holds the landing rules it shares with the chat's Git card.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Tip } from "../../components/ui/tooltip";
import { openLink } from "../../lib/api";
import { anotherActive, findSession, isBusy, useApp } from "../../stores/app";
import { DeleteWorktreeDialog } from "./DeleteWorktreeDialog";

/**
 * What landing a worktree session's branch (Open PR, Merge) waits on: the
 * session running, uncommitted work, or another landing action in flight.
 * Shared with the chat's Git card so both use the same PR call and rules.
 */
export function useLanding(sessionId: string) {
  const busy = useApp((s) => {
    const session = findSession(s, sessionId);
    return session ? isBusy(s, session) : false;
  });
  // The worktree has uncommitted work: landing it would leave that behind.
  const dirty = useApp((s) => {
    const st = s.git[`s:${sessionId}`];
    return !st || st === "loading" || st.files.length > 0;
  });
  const [pending, setPending] = useState<"pr" | "merge" | null>(null);
  /** Runs one landing action at a time. */
  const land = (which: "pr" | "merge", action: () => Promise<void>) => {
    setPending(which);
    void action().finally(() => setPending(null));
  };
  return { busy, dirty, pending, land };
}

/** The card for one session. */
export function WorktreeCard({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const session = useApp((s) => findSession(s, sessionId));
  const { busy, dirty, pending, land } = useLanding(sessionId);
  const shared = useApp((s) => (session ? anotherActive(s, session.projectId, sessionId) : false));
  const [asking, setAsking] = useState(false);
  const projectId = session?.projectId;
  // The branch the worktree started from: the project folder's own.
  const base = useApp((s) => {
    const st = projectId ? s.git[`p:${projectId}`] : undefined;
    return st && st !== "loading" ? st.branch : null;
  });
  const prUrl = useApp((s) => s.prUrls[sessionId]);
  const openPr = useApp((s) => s.openPr);
  const mergeWorktree = useApp((s) => s.mergeWorktree);
  const refreshGit = useApp((s) => s.refreshGit);
  const worktree = !!session?.worktreePath;
  const projectBusy = useApp((s) =>
    session && projectId
      ? (s.sessions[projectId] ?? []).some(
          (x) => x.id !== sessionId && !x.worktreePath && isBusy(s, x),
        )
      : false,
  );
  useEffect(() => {
    if (worktree && projectId) void refreshGit({ projectId });
  }, [worktree, projectId, refreshGit]);
  if (!session) return null;
  const card =
    "mx-3 mt-auto mb-3 rounded-[10px] border border-input p-[11px] text-[12px] text-muted-foreground";
  if (session.worktreePath && session.branch) {
    const button = (
      <button
        type="button"
        disabled={busy}
        onClick={() => setAsking(true)}
        className="mt-2.5 rounded-[7px] border border-red/40 px-2.5 py-1 text-[12px] text-red disabled:opacity-40"
      >
        {t("changes.deleteWorktree")}
      </button>
    );
    // A chat working in the project folder would have files rewritten under it.
    const off = busy || dirty || pending !== null;
    const offMerge = off || projectBusy;
    const small =
      "rounded-[7px] border border-input bg-muted px-2.5 py-1 text-[12px] text-foreground disabled:opacity-40";
    return (
      <div className={card}>
        <b className="mb-1 block text-foreground">{t("changes.worktreeTitle")}</b>
        {t("changes.worktreeBefore")}{" "}
        <span className="font-mono text-foreground">{session.branch}</span>
        {t("changes.worktreeAfter")}
        {prUrl && (
          <button
            type="button"
            onClick={() => void openLink(prUrl)}
            className="mt-2 block text-left text-primary underline"
          >
            {t("changes.prOpen")}
          </button>
        )}
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {!prUrl && (
            <button
              type="button"
              disabled={off}
              title={dirty ? t("changes.commitFirst") : undefined}
              onClick={() => land("pr", () => openPr(session.id))}
              className="rounded-[7px] bg-primary px-2.5 py-1 text-[12px] font-semibold text-primary-foreground disabled:opacity-40"
            >
              {pending === "pr" ? t("changes.opening") : t("changes.openPr")}
            </button>
          )}
          <button
            type="button"
            disabled={offMerge}
            title={
              dirty ? t("changes.commitFirst") : projectBusy ? t("changes.projectBusy") : undefined
            }
            onClick={() => land("merge", () => mergeWorktree(session.id))}
            className={small}
          >
            {base ? t("changes.mergeInto", { branch: base }) : t("changes.mergeIntoProject")}
          </button>
        </div>
        <div>
          {busy ? (
            <Tip label={t("changes.stopFirst")}>
              {/* A disabled button gets no hover events, so the tip sits on a wrapper. */}
              <span className="inline-block">{button}</span>
            </Tip>
          ) : (
            button
          )}
        </div>
        <DeleteWorktreeDialog
          sessionId={session.id}
          branch={session.branch}
          open={asking}
          onOpenChange={setAsking}
        />
      </div>
    );
  }
  if (!shared) return null;
  return (
    <div className={card}>
      <b className="mb-1 block text-foreground">{t("changes.sharedTitle")}</b>
      {t("changes.sharedText")}
    </div>
  );
}
