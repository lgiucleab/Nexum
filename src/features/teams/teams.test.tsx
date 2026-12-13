/** Tests for agent teams in the window: sidebar section, New team, hand-over card. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import en from "../../i18n/en.json";
import "../../i18n";
import type { Account, HandOver, Session, Team } from "../../lib/api";
import { HandOverCard } from "./HandOverCard";
import { NewTeamDialog } from "./NewTeamDialog";
import { TeamsSection, teamSessionIds } from "./TeamsSection";

const claude: Account = {
  id: "a1",
  client: "claude",
  name: "Work",
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
};
const opencode: Account = {
  ...claude,
  id: "a2",
  client: "open_code",
  name: "Zen",
  color: "#a78bfa",
};
const session = (id: string, status: Session["status"] = "idle"): Session => ({
  id,
  projectId: "p1",
  accountId: "a1",
  client: "claude",
  title: id,
  model: null,
  mode: "chat",
  worktreePath: "/w",
  branch: "nexum/voice-input",
  cliSessionId: null,
  status,
  createdAt: 1,
  effort: null,
  permissionMode: null,
  originDevice: null,
  handedTo: null,
  lastActivityAt: null,
});
const hand = (over: Partial<HandOver> = {}): HandOver => ({
  id: "h1",
  from: "builder",
  to: "reviewer",
  text: "Done: mic button.",
  withDiff: true,
  createdAt: 1,
  ...over,
});
const team: Team = {
  id: "team1",
  projectId: "p1",
  name: "Voice input",
  auto: false,
  maxRounds: 3,
  reviews: 0,
  createdAt: 1,
  agents: [
    { role: "planner", sessionId: "t1" },
    { role: "builder", sessionId: "t2" },
    { role: "reviewer", sessionId: "t3" },
  ],
  handovers: [hand()],
};

test("team agents are left out of the plain sessions list", () => {
  expect(teamSessionIds([team])).toEqual(new Set(["t1", "t2", "t3"]));
});

test("the sidebar shows the team, its agents and who needs the owner", async () => {
  const onOpenTeam = vi.fn();
  const onOpenAgent = vi.fn();
  render(
    <TeamsSection
      teams={[team]}
      sessions={[session("t1"), session("t2"), session("t3", "running")]}
      accounts={[claude]}
      needs={new Set()}
      onNew={() => {}}
      onOpenTeam={onOpenTeam}
      onOpenAgent={onOpenAgent}
    />,
  );
  expect(screen.getByText(en.teams.title)).toBeInTheDocument();
  expect(screen.getByText(en.teams.state.waitingForYou)).toBeInTheDocument();
  expect(screen.getByText(en.teams.state.handOver)).toBeInTheDocument();
  expect(screen.getByText(en.teams.state.working)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /Voice input/ }));
  expect(onOpenTeam).toHaveBeenCalledWith(team);
  await userEvent.click(screen.getByRole("button", { name: new RegExp(en.teams.roles.reviewer) }));
  expect(onOpenAgent).toHaveBeenCalledWith("t3");
});

test("New team defaults each role's mode, keeps automatic mode off, and submits", async () => {
  const onCreate = vi.fn(async () => true);
  const onClose = vi.fn();
  render(
    <NewTeamDialog
      projectId="p1"
      accounts={[claude, opencode]}
      onCreate={onCreate}
      onClose={onClose}
    />,
  );
  const start = screen.getByRole("button", { name: en.teams.new.start });
  expect(start).toBeDisabled();
  await userEvent.type(screen.getByLabelText(en.teams.new.task), "Voice input");
  await userEvent.click(screen.getByRole("combobox", { name: "Account for Reviewer" }));
  await userEvent.click(await screen.findByRole("option", { name: /Zen/ }));
  expect(screen.getByRole("switch")).not.toBeChecked();
  await userEvent.click(start);
  expect(onCreate).toHaveBeenCalledWith({
    projectId: "p1",
    name: "Voice input",
    agents: [
      { role: "planner", accountId: "a1", client: "claude", permissionMode: "plan" },
      { role: "builder", accountId: "a1", client: "claude", permissionMode: "acceptEdits" },
      // OpenCode's own mode names.
      { role: "reviewer", accountId: "a2", client: "open_code", permissionMode: "plan" },
    ],
    auto: false,
    maxRounds: 3,
  });
  expect(onClose).toHaveBeenCalled();
});

test("New team from a chat presets the account, automatic mode and top effort", async () => {
  const onCreate = vi.fn(async () => true);
  render(
    <NewTeamDialog
      projectId="p1"
      accounts={[claude, opencode]}
      preset={{ accountId: "a2", client: "open_code", briefFrom: "s9" }}
      onCreate={onCreate}
      onClose={() => {}}
    />,
  );
  expect(screen.getByText(en.teams.new.fromChat)).toBeInTheDocument();
  expect(screen.getByRole("switch")).toBeChecked();
  await userEvent.type(screen.getByLabelText(en.teams.new.task), "Voice input");
  await userEvent.click(screen.getByRole("button", { name: en.teams.new.start }));
  expect(onCreate).toHaveBeenCalledWith({
    projectId: "p1",
    name: "Voice input",
    agents: [
      { role: "planner", accountId: "a2", client: "open_code", permissionMode: "plan" },
      { role: "builder", accountId: "a2", client: "open_code", permissionMode: "build" },
      { role: "reviewer", accountId: "a2", client: "open_code", permissionMode: "plan" },
    ],
    auto: true,
    maxRounds: 3,
    // OpenCode takes no effort.
    effort: null,
    briefFrom: "s9",
  });
});

test("the hand-over card sends, edits, redirects and dismisses", async () => {
  const onSend = vi.fn();
  const onDismiss = vi.fn();
  const { rerender } = render(
    <HandOverCard handOver={hand()} team={team} onSend={onSend} onDismiss={onDismiss} />,
  );
  expect(screen.getByText("Send to Reviewer")).toBeInTheDocument();
  expect(screen.getByText("round 1 of 3")).toBeInTheDocument();
  expect(screen.getByText(en.teams.card.withDiff)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: en.teams.card.send }));
  expect(onSend).toHaveBeenLastCalledWith(undefined, undefined);

  rerender(
    <HandOverCard
      handOver={hand({ id: "h2" })}
      team={team}
      onSend={onSend}
      onDismiss={onDismiss}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: en.teams.card.edit }));
  const box = screen.getByLabelText(en.teams.card.text);
  await userEvent.clear(box);
  await userEvent.type(box, "Only the mic button.");
  await userEvent.click(screen.getByRole("button", { name: en.teams.card.send }));
  expect(onSend).toHaveBeenLastCalledWith(undefined, "Only the mic button.");

  await userEvent.selectOptions(screen.getByLabelText(en.teams.card.other), "planner");
  expect(onSend).toHaveBeenLastCalledWith("planner", undefined);
  await userEvent.click(screen.getByRole("button", { name: en.teams.card.dismiss }));
  expect(onDismiss).toHaveBeenCalled();
});

test("a handed-over message says which agent it came from", async () => {
  const { ChatTranscript } = await import("../chat/ChatTranscript");
  const { buildTranscript } = await import("../chat/transcript");
  const items = buildTranscript([
    { event: { type: "user_message", text: "Plan: step 1", from: "planner" }, at: 1 },
    { event: { type: "user_message", text: "mine" }, at: 2 },
  ]);
  render(<ChatTranscript items={items} client="claude" onAnswer={() => {}} />);
  expect(screen.getAllByText("From Planner")).toHaveLength(1);
});
