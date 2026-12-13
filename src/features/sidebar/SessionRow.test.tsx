/** Tests for a session row in the sidebar. */
import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import i18n from "../../i18n";
import type { Account, Session } from "../../lib/api";
import { SessionRow } from "./SessionRow";

const account: Account = {
  id: "a1",
  client: "claude",
  name: "Work",
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
};
const session: Session = {
  id: "s1",
  projectId: "p1",
  accountId: "a1",
  client: "claude",
  title: "Fix PATH on Finder launch",
  model: null,
  mode: "chat",
  worktreePath: null,
  branch: null,
  cliSessionId: null,
  status: "idle",
  createdAt: 1,
  effort: null,
  permissionMode: null,
  originDevice: null,
  handedTo: null,
  lastActivityAt: null,
};

afterEach(() => act(() => void i18n.changeLanguage("en")));

test("the age slot is localised", async () => {
  await act(() => i18n.changeLanguage("es"));
  const row = (now: number) => (
    <SessionRow
      session={{ ...session, lastActivityAt: 1 }}
      now={now}
      account={account}
      line={null}
      shortcut={null}
      active={false}
      onSelect={() => {}}
    />
  );
  const { rerender } = render(row(1));
  expect(screen.getByText("ahora")).toBeInTheDocument();
  rerender(row(1 + 5 * 60_000));
  expect(screen.getByText("5 min")).toBeInTheDocument();
});

test("session row shows the attention line when a permission is pending", () => {
  render(
    <SessionRow
      session={session}
      account={account}
      line={{ kind: "needs", tool: "Edit" }}
      shortcut={null}
      active={false}
      onSelect={() => {}}
    />,
  );
  const line = screen.getByText(i18n.t("sidebar.wantsToUse", { tool: "Edit" }));
  expect(line).toHaveClass("text-attention-text");
});

test("session row shows the last reply line otherwise", () => {
  render(
    <SessionRow
      session={session}
      account={account}
      line={{ kind: "text", text: "Tests green." }}
      shortcut={null}
      active={false}
      onSelect={() => {}}
    />,
  );
  expect(screen.getByText("Tests green.")).toHaveClass("text-muted-foreground");
});

test("session row shows the shortcut for the first nine rows only", () => {
  const { rerender } = render(
    <SessionRow
      session={session}
      account={account}
      line={null}
      shortcut={3}
      active={false}
      onSelect={() => {}}
    />,
  );
  expect(screen.getByText(/3$/)).toBeInTheDocument();
  rerender(
    <SessionRow
      session={session}
      account={account}
      line={null}
      shortcut={null}
      active={false}
      onSelect={() => {}}
    />,
  );
  expect(screen.queryByText(/\d$/)).toBeNull();
});

test("session row shows a clock badge with the earliest send time", () => {
  const at = new Date(2026, 11, 8, 14, 5).getTime();
  render(
    <SessionRow
      session={session}
      account={account}
      line={null}
      shortcut={null}
      active={false}
      onSelect={() => {}}
      queuedAt={at}
    />,
  );
  expect(screen.getByLabelText(/^Queued, sends at (14|2):05/)).toBeInTheDocument();
});

test("card shows title, state, branch and agent on two lines", () => {
  const now = 100 * 3_600_000;
  render(
    <SessionRow
      session={{ ...session, branch: "nexum/fix", lastActivityAt: now - 3_600_000 }}
      account={account}
      line={null}
      shortcut={null}
      active={false}
      onSelect={() => {}}
      lastTurnEndedAt={now - 3_600_000}
      now={now}
    />,
  );
  expect(screen.getByText("Fix PATH on Finder launch")).toBeInTheDocument();
  expect(screen.getByText("Done")).toHaveClass("text-green");
  expect(screen.getByText("nexum/fix · Claude")).toHaveClass("text-faint");
});

test("main-checkout session shows the project branch", () => {
  render(
    <SessionRow
      session={session}
      account={account}
      line={null}
      shortcut={null}
      active={false}
      onSelect={() => {}}
      projectBranch="main"
    />,
  );
  expect(screen.getByText("main · Claude")).toBeInTheDocument();
});
