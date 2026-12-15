/** Tests for the Chat · CLI switch. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import type { Session } from "../../lib/api";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { ViewSwitch } = await import("./ViewSwitch");

const session = { id: "s1", status: "idle" } as Session;
let calls: unknown[][] = [];

beforeEach(() => {
  calls = [];
  useApp.setState({
    ...initialState,
    openCli: async (id) => void calls.push(["cli", id]),
    closeCli: async (id) => void calls.push(["closeCli", id]),
  });
});

const show = (view: "chat" | "cli") =>
  render(
    <TooltipProvider>
      <ViewSwitch session={session} view={view} />
    </TooltipProvider>,
  );

test("the switch has Chat and CLI buttons only, no IDE", () => {
  show("chat");
  expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
    "Chat",
    "Terminal",
  ]);
  expect(screen.queryByRole("button", { name: "IDE" })).toBeNull();
});

test("CLI opens the CLI view; Chat goes back from it", () => {
  const { unmount } = show("chat");
  fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
  unmount();
  show("cli");
  fireEvent.click(screen.getByRole("button", { name: "Chat" }));
  expect(calls).toEqual([
    ["cli", "s1"],
    ["closeCli", "s1"],
  ]);
});
