/** Tests for "Hand off": the account menu and the note in the old chat. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import "../../i18n";
import type { Account, Session } from "../../lib/api";
import { useApp } from "../../stores/app";
import { TooltipProvider } from "../../components/ui/tooltip";
import { HandedOffNote, HandOffMenu } from "./HandOff";

const acc = (id: string, name: string, extra: Partial<Account> = {}): Account => ({
  id,
  client: "claude",
  name,
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
  ...extra,
});
const session = (id: string, extra: Partial<Session> = {}): Session => ({
  id,
  projectId: "p1",
  accountId: "a1",
  client: "claude",
  title: id,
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
  ...extra,
});
const handed: string[][] = [];
const opened: unknown[] = [];

beforeEach(() => {
  handed.length = 0;
  opened.length = 0;
  useApp.setState({
    accounts: [acc("a1", "Work"), acc("a2", "Personal", { icon: "●" }), acc("a3", "Old")],
    status: {
      a1: { signedIn: true, method: null },
      a2: { signedIn: true, method: null },
      a3: { signedIn: false, method: null },
    },
    usage: {},
    sessions: { p1: [session("s1", { handedTo: "s2" }), session("s2", { accountId: "a2" })] },
    continuing: null,
    handOff: async (s: string, a: string) => {
      handed.push([s, a]);
    },
    open: async (c: unknown) => {
      opened.push(c);
    },
  });
});

test("the menu lists the other signed-in accounts and hands off to the picked one", async () => {
  render(<HandOffMenu session={session("s1")} />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "Hand off" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(await screen.findByRole("menuitem", { name: /Personal/ })).toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: /Work/ })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: /Old/ })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: /Personal/ }));
  expect(handed).toEqual([["s1", "a2"]]);
});

test("the old chat names where it went and opens it", () => {
  render(<HandedOffNote session={session("s1", { handedTo: "s2" })} />);
  expect(screen.getByText(/Handed off to Personal/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(opened).toEqual([{ kind: "session", id: "s2", view: "chat" }]);
});

test("with no other account to take the chat, the button is greyed out and says why", async () => {
  useApp.setState({ accounts: [acc("a1", "Work"), acc("a3", "Old")] });
  render(
    <TooltipProvider>
      <HandOffMenu session={session("s1")} />
    </TooltipProvider>,
  );
  const button = screen.getByRole("button", { name: "Hand off" });
  expect(button).toHaveAttribute("aria-disabled", "true");
  fireEvent.focus(button);
  expect(
    (await screen.findAllByText("No other account can take this chat")).length,
  ).toBeGreaterThan(0);
  fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
  expect(screen.queryByRole("menu")).toBeNull();
});
