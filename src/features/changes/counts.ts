/**
 * Lines changed for a git target, shared by the right panel's menu.
 */
import { useMemo } from "react";
import type { DiffCounts, GitTarget } from "../../lib/api";
import { findSession, useApp } from "../../stores/app";
import { diffCounts } from "../chat/transcript";

/**
 * Lines changed for a target, as the right panel's menu shows them: a worktree session's own edits, else its project folder's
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
