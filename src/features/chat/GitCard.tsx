/**
 * The Git actions card at the top right of a chat: "Open in {editor}", the
 * branch, the change summary and, for a worktree session, "Open pull
 * request". It sits in its own column so it never covers the transcript;
 * on narrow windows and split panes it folds into an icon button.
 */
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { BranchIcon } from "../../components/icons";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";
import { openLink, type DiffCounts, type GitTarget } from "../../lib/api";
import { useBreakpoint } from "../../lib/breakpoint";
import { findSession, useApp } from "../../stores/app";
import { errorText } from "../changes/ChangesTab";
import { useLanding } from "../changes/WorktreeCard";
import { useEditor } from "../sidebar/OpenInEditor";
import { diffCounts } from "./transcript";

/** Props: the session, and whether it sits in a split pane (always folded there). */
type Props = { sessionId: string; compact: boolean };

/** The card, or its icon button; nothing when the project is not a known git repository. */
export function GitCard({ sessionId, compact }: Props) {
  const { t } = useTranslation();
  const desktop = useBreakpoint() === "desktop";
  const project = useApp((s) => {
    const session = findSession(s, sessionId);
    return session ? s.git[`p:${session.projectId}`] : undefined;
  });
  const worktree = useApp((s) => !!findSession(s, sessionId)?.worktreePath);
  const refreshGit = useApp((s) => s.refreshGit);
  // Open PR waits on the worktree's status (uncommitted work), which nothing else may have read yet.
  useEffect(() => {
    if (worktree) void refreshGit({ sessionId });
  }, [worktree, sessionId, refreshGit]);
  // Not a repository (null), or not read yet: there is nothing to act on.
  if (!project || project === "loading") return null;
  if (desktop && !compact)
    return (
      <div className="mt-3.5 mr-3.5 w-[230px] shrink-0 self-start rounded-xl border border-border bg-panel p-1.5 text-[12.5px]">
        <Rows sessionId={sessionId} />
      </div>
    );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("git.actions")}
          title={t("git.actions")}
          className="mt-3 mr-2.5 grid size-7 shrink-0 place-items-center self-start rounded-[7px] text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <BranchIcon />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[230px] bg-panel p-1.5 text-[12.5px]">
        <Rows sessionId={sessionId} />
      </PopoverContent>
    </Popover>
  );
}

/** The card's rows, the same in the column and in the folded popover. */
function Rows({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const session = useApp((s) => findSession(s, sessionId));
  const project = useApp((s) => (session ? s.git[`p:${session.projectId}`] : undefined));
  const own = useApp((s) => s.git[`s:${sessionId}`]);
  const prUrl = useApp((s) => s.prUrls[sessionId]);
  // The PR action's failure lands here (gitAction); the Changes tab may not be open to show it.
  const error = useApp((s) => s.gitOutput[`s:${sessionId}`]);
  const openPr = useApp((s) => s.openPr);
  const { busy, dirty, pending, land } = useLanding(sessionId);
  const editor = useEditor();
  const worktree = !!session?.worktreePath;
  // Main checkout: undefined = not read yet, null = unreadable; neither is "No changes".
  const c = useTargetCounts({ sessionId });
  if (!session || !project || project === "loading") return null;
  const base = project.branch;
  const branch = worktree ? session.branch : base;
  const dirtyTree = worktree && !!own && own !== "loading" && own.files.length > 0;
  const changed = dirtyTree || (!!c && c.added + c.removed + c.untracked > 0);
  const row = "flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-left";
  const action = `${row} text-foreground hover:bg-muted disabled:opacity-40 disabled:hover:bg-transparent`;
  return (
    <>
      {editor.loaded && (
        <button
          type="button"
          disabled={!editor.current}
          onClick={() =>
            void editor.open(worktree ? { sessionId } : { projectId: session.projectId })
          }
          className={action}
        >
          {editor.current
            ? t("sidebar.openIn", { name: editor.current.name })
            : t("sidebar.noEditor")}
        </button>
      )}
      <hr className="mx-0 my-1 border-border" />
      {branch && (
        <div className={`${row} font-mono text-[12px] text-muted-foreground`}>
          <span className="truncate">{branch}</span>
        </div>
      )}
      {worktree &&
        (prUrl ? (
          <button type="button" onClick={() => void openLink(prUrl)} className={action}>
            {t("changes.prOpen")}
          </button>
        ) : (
          <button
            type="button"
            disabled={busy || dirty || pending !== null}
            title={dirty ? t("changes.commitFirst") : undefined}
            onClick={() => land("pr", () => openPr(sessionId))}
            className={action}
          >
            {pending === "pr" ? t("changes.opening") : t("git.openPr")}
          </button>
        ))}
      {worktree && error && (
        <p className="px-2 py-1 text-[11.5px] break-words text-red select-text">
          {errorText(error, t)}
        </p>
      )}
      {c && (
        <div className={`${row} text-muted-foreground`}>
          <span className="flex-1 truncate">
            {!changed
              ? t("git.noChanges")
              : worktree && base
                ? t("git.changesVs", { base })
                : t("git.uncommitted")}
          </span>
          {c.added + c.removed > 0 && (
            <span className="flex gap-1.5 font-mono text-[11px]">
              <span className="text-green">{t("sidebar.added", { count: c.added })}</span>
              <span className="text-red">{t("sidebar.removed", { count: c.removed })}</span>
            </span>
          )}
        </div>
      )}
    </>
  );
}

/**
 * Lines changed for a target, as the Git card and the right panel's menu
 * show them: a worktree session's own edits, else its project folder's
 * counts. undefined = not read yet, null = not a repository.
 */
export function useTargetCounts(target: GitTarget | null): DiffCounts | null | undefined {
  const sessionId = target && "sessionId" in target ? target.sessionId : null;
  const session = useApp((s) => (sessionId ? findSession(s, sessionId) : undefined));
  const projectId =
    session?.projectId ?? (target && "projectId" in target ? target.projectId : null);
  const counts = useApp((s) => (projectId ? s.counts[projectId] : undefined));
  const events = useApp((s) => (sessionId ? s.events[sessionId] : undefined));
  // shortcut: a worktree's "vs base" counts are the session's own edits (its Diff events), not
  // `git diff base...`; commits made by hand in the worktree are missed. Upgrade with a backend count.
  const agentCounts = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const { event } of events ?? [])
      if (event.type === "diff") {
        const c = diffCounts(event.unified);
        added += c.added;
        removed += c.removed;
      }
    return { added, removed, untracked: 0 };
  }, [events]);
  return session?.worktreePath ? agentCounts : counts;
}
