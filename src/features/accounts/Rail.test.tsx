/** Tests for the rail's account menu. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { Rail } = await import("./Rail");
const { account } = await import("../panes/testing");

beforeEach(() => useApp.setState({ ...initialState, accounts: [account] }));

test("account_without_login_shows_sign_in_here", async () => {
  // A synced account arrives with no login on this device.
  useApp.setState({ status: { a1: { signedIn: false, method: null } } });
  render(
    <TooltipProvider>
      <Rail />
    </TooltipProvider>,
  );
  fireEvent.pointerDown(screen.getByRole("button", { name: "Work" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(await screen.findByText("Sign in on this device…")).toBeInTheDocument();
});
