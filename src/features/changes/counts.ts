/**
 * Lines changed for a git target, shared by the right panel's menu.
 */
import type { DiffCounts, GitTarget } from "../../lib/api";
import { findSession, targetKey, useApp } from "../../stores/app";

/**
 * Lines changed for a target, as the right panel's menu shows them: a worktree session's
 * worktree against its base branch, else its project folder's counts. Both come from git
 * (`refreshGit` and `refreshCounts`). undefined = not read yet, null = not a repository.
 */
export function useTargetCounts(target: GitTarget | null): DiffCounts | null | undefined {
  const sessionId = target && "sessionId" in target ? target.sessionId : null;
  const session = useApp((s) => (sessionId ? findSession(s, sessionId) : undefined));
  const projectId =
    session?.projectId ?? (target && "projectId" in target ? target.projectId : null);
  const key = session?.worktreePath && target ? targetKey(target) : projectId;
  return useApp((s) => (key ? s.counts[key] : undefined));
}
