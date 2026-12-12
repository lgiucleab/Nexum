/** Shared fixtures for the pane tests: a project, an account and sessions. */
import type { Account, Project, Session } from "../../lib/api";

export const project: Project = { id: "p1", name: "nexum", path: "/p", createdAt: 1 };
export const account: Account = {
  id: "a1",
  client: "claude",
  name: "Work",
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
};
/** A stored session with overrides. */
export const session = (id: string, extra: Partial<Session> = {}): Session => ({
  id,
  projectId: "p1",
  accountId: "a1",
  client: "claude",
  title: `Title ${id}`,
  model: null,
  mode: "chat",
  worktreePath: null,
  branch: null,
  cliSessionId: null,
  status: "stopped",
  createdAt: 1,
  effort: null,
  permissionMode: null,
  originDevice: null,
  handedTo: null,
  lastActivityAt: null,
  ...extra,
});
