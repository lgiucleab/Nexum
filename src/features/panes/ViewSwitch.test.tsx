/** Tests for the Chat · CLI · IDE switch. */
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
    showView: async (id, view) => void calls.push(["show", id, view]),
  });
});

const show = (view: "chat" | "cli" | "ide") =>
  render(
    <TooltipProvider>
      <ViewSwitch session={session} view={view} />
    </TooltipProvider>,
  );

test("IDE opens the IDE view; Chat goes back from it", () => {
  const { unmount } = show("chat");
  fireEvent.click(screen.getByRole("button", { name: "IDE" }));
  unmount();
  show("ide");
  expect(screen.getByRole("button", { name: "IDE" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Chat" }));
  fireEvent.click(screen.getByRole("button", { name: "CLI" }));
  expect(calls).toEqual([
    ["show", "s1", "ide"],
    ["show", "s1", "chat"],
    ["cli", "s1"],
  ]);
});
