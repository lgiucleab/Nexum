/** Tests for Compare: the start dialog and the bar that sends to both chats. */
import userEvent from "@testing-library/user-event";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import type { Account, Session } from "../../lib/api";
import { useApp } from "../../stores/app";
import { CompareBar } from "./CompareBar";
import { CompareButton, CompareDialog } from "./CompareDialog";
import { TooltipProvider } from "../../components/ui/tooltip";

const acc = (id: string, name: string): Account => ({
  id,
  client: "claude",
  name,
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
});
const log: unknown[][] = [];

beforeEach(() => {
  log.length = 0;
  useApp.setState({
    accounts: [acc("a1", "Work"), acc("a2", "Personal")],
    status: { a1: { signedIn: true, method: null }, a2: { signedIn: true, method: null } },
    sessions: { p1: [] },
    compare: { projectId: "p1", ids: ["c1", "c2"] },
    startCompare: async (...args: unknown[]) => {
      log.push(["start", ...args]);
      return true;
    },
    sendBoth: async (text: string) => {
      log.push(["send", text]);
    },
    stopBoth: async () => {
      log.push(["stop"]);
    },
    closeCompare: () => log.push(["close"]),
  });
});

test("the dialog starts a compare on two accounts with the prompt", async () => {
  const close = vi.fn();
  render(<CompareDialog projectId="p1" accountId="a1" onClose={close} />);
  expect(screen.getByLabelText("Chat A")).toHaveValue("a1");
  expect(screen.getByLabelText("Chat B")).toHaveValue("a2");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Add rate limiting" } });
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  await vi.waitFor(() => expect(close).toHaveBeenCalled());
  expect(log).toEqual([["start", "p1", ["a1", "a2"], "Add rate limiting"]]);
});

test("the bar sends to both, stops both and closes", () => {
  const running = { id: "c1", projectId: "p1", status: "running" } as Session;
  useApp.setState({ sessions: { p1: [running] } });
  render(<CompareBar />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "again" } });
  fireEvent.click(screen.getByRole("button", { name: "Send to both" }));
  fireEvent.click(screen.getByRole("button", { name: "Stop both" }));
  fireEvent.click(screen.getByRole("button", { name: "Close compare" }));
  expect(log).toEqual([["send", "again"], ["stop"], ["close"]]);
});

test("an OpenCode account doesn't count toward Compare", () => {
  useApp.setState({ accounts: [acc("a1", "Work"), { ...acc("o1", "Free"), client: "open_code" }] });
  render(
    <TooltipProvider>
      <CompareButton onOpen={() => {}} />
    </TooltipProvider>,
  );
  expect(screen.getByRole("button", { name: "Compare" })).toHaveAttribute("aria-disabled", "true");
});

test("with one account the dialog says a second one is needed", () => {
  useApp.setState({ accounts: [acc("a1", "Work")] });
  render(<CompareDialog projectId="p1" accountId="a1" onClose={() => {}} />);
  expect(screen.getByText("Pick two different accounts")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
});

test("the Compare button needs two usable accounts, and says so when greyed out", async () => {
  const opened: number[] = [];
  const view = render(
    <TooltipProvider>
      <CompareButton onOpen={() => opened.push(1)} />
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  expect(opened).toEqual([1]);
  view.unmount();
  useApp.setState({ accounts: [acc("a1", "Work")] });
  render(
    <TooltipProvider>
      <CompareButton onOpen={() => opened.push(2)} />
    </TooltipProvider>,
  );
  const button = screen.getByRole("button", { name: "Compare" });
  expect(button).toHaveAttribute("aria-disabled", "true");
  // React Aria shows tooltips on keyboard focus.
  await userEvent.tab();
  expect(button).toHaveFocus();
  expect(
    (await screen.findAllByText("Needs two signed-in Claude accounts")).length,
  ).toBeGreaterThan(0);
  fireEvent.click(button);
  expect(opened).toEqual([1]);
});
