/** Tests for the rail: the account menu and the avatar that opens Settings. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { Rail } = await import("./Rail");
const { account } = await import("../panes/testing");
const { default: en } = await import("../../i18n/en.json");
const { useSettings } = await import("../../stores/settings");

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

test("the avatar opens Settings on Profile and closes it again", () => {
  useSettings.setState({ open: false, section: "about" });
  render(
    <TooltipProvider>
      <Rail />
    </TooltipProvider>,
  );
  const avatar = screen.getByRole("button", { name: en.settings.open });
  fireEvent.click(avatar);
  expect(useSettings.getState()).toMatchObject({ open: true, section: "profile" });
  expect(avatar).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(avatar);
  expect(useSettings.getState().open).toBe(false);
});

test("a collapsed sidebar can be restored from the rail on any screen", async () => {
  const { useSidebar } = await import("../../stores/sidebar");
  useSettings.setState({ open: true, section: "about" });
  render(
    <TooltipProvider>
      <Rail />
    </TooltipProvider>,
  );
  expect(screen.queryByRole("button", { name: en.sidebar.show })).toBeNull();
  act(() => useSidebar.setState({ collapsed: true }));
  fireEvent.click(screen.getByRole("button", { name: en.sidebar.show }));
  expect(useSidebar.getState().collapsed).toBe(false);
  expect(screen.queryByRole("button", { name: en.sidebar.show })).toBeNull();
  useSettings.setState({ open: false });
});

test("an account with no limits reading yet does not claim 0%", async () => {
  useApp.setState({ status: { a1: { signedIn: true, method: null } }, usage: { a1: null } });
  render(
    <TooltipProvider delayDuration={0}>
      <Rail />
    </TooltipProvider>,
  );
  fireEvent.focus(screen.getByRole("button", { name: "Work" }));
  expect((await screen.findAllByText(/no limits read yet/)).length).toBeGreaterThan(0);
  expect(screen.queryAllByText(/0%/)).toHaveLength(0);
});
