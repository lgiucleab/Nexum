/**
 * The card at the bottom of the Changes tab: for a session in its own
 * worktree, where it works and a way to delete it; for a session sharing the
 * project folder with another active one, a warning. Nothing otherwise.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Tip } from "../../components/ui/tooltip";
import { anotherActive, findSession, isBusy, useApp } from "../../stores/app";
import { DeleteWorktreeDialog } from "./DeleteWorktreeDialog";

/** The card for one session. */
export function WorktreeCard({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const session = useApp((s) => findSession(s, sessionId));
  const busy = useApp((s) => (session ? isBusy(s, session) : false));
  const shared = useApp((s) => (session ? anotherActive(s, session.projectId, sessionId) : false));
  const [asking, setAsking] = useState(false);
  if (!session) return null;
  const card = "mx-3 mt-auto mb-3 rounded-[10px] border border-line2 p-[11px] text-[12px] text-dim";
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
    return (
      <div className={card}>
        <b className="mb-1 block text-text">{t("changes.worktreeTitle")}</b>
        {t("changes.worktreeBefore")} <span className="font-mono text-text">{session.branch}</span>
        {t("changes.worktreeAfter")}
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
      <b className="mb-1 block text-text">{t("changes.sharedTitle")}</b>
      {t("changes.sharedText")}
    </div>
  );
}
