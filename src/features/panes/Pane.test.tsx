/** Tests for a pane's footer (usage meter) and header (its own Chat/CLI switch). */
import { render as rtlRender, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, attach() {}, detach() {}, isRunning: () => false },
}));

const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
/** Renders inside the tooltip provider, as the app does. */
const render = (ui: React.ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);
const { PaneFooter } = await import("./PaneFooter");
const { PaneHeader } = await import("./PaneHeader");
const { account, session } = await import("./testing");

/** Puts one account with `fiveHourPct` used, resetting in 3h 12m, in the store. */
function withUsage(fiveHourPct: number) {
  const resets = new Date(Date.now() + (3 * 60 + 12) * 60_000 + 30_000).toISOString();
  useApp.setState({
    ...initialState,
    accounts: [account],
    usage: {
      a1: {
        ts: 1,
        status: null,
        costUsd: null,
        usage: {
          five_hour_pct: fiveHourPct,
          five_hour_resets_at: resets,
          seven_day_pct: null,
          seven_day_resets_at: null,
        },
      },
    },
  });
}

test("pane footer shows usage and time to reset", () => {
  withUsage(31);
  render(
    <PaneFooter content={{ kind: "session", id: "s1", view: "chat" }} session={session("s1")} />,
  );
  expect(screen.getByText("31% · 3h 12m")).toBeInTheDocument();
  expect(screen.getByText("Work")).toBeInTheDocument();
});

test("each chat pane's header has its own Chat/CLI switch, disabled while a turn runs", () => {
  withUsage(0);
  render(
    <PaneHeader
      index={0}
      content={{ kind: "session", id: "s1", view: "chat" }}
      session={session("s1", { status: "running" })}
    />,
  );
  expect(screen.getByRole("button", { name: "Terminal" })).toBeDisabled();
});

test("the footer no longer carries the switch", () => {
  withUsage(0);
  render(
    <PaneFooter content={{ kind: "session", id: "s1", view: "chat" }} session={session("s1")} />,
  );
  expect(screen.queryByRole("button", { name: "Terminal" })).toBeNull();
});
