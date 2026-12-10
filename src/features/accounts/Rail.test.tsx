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
const { default: en } = await import("../../i18n/en.json");
const { useUpdates } = await import("../updates/store");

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

test("the settings menu marks the language in use", async () => {
  render(
    <TooltipProvider>
      <Rail />
    </TooltipProvider>,
  );
  fireEvent.pointerDown(screen.getByRole("button", { name: en.settings.title }), {
    button: 0,
    ctrlKey: false,
  });
  expect(await screen.findByRole("menuitemradio", { name: en.settings.en })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  expect(screen.getByRole("menuitemradio", { name: en.settings.es })).toHaveAttribute(
    "aria-checked",
    "false",
  );
});

test("the settings menu checks for updates", async () => {
  const checkNow = vi.fn(async () => {});
  useUpdates.setState({ checkNow });
  render(
    <TooltipProvider>
      <Rail />
    </TooltipProvider>,
  );
  fireEvent.pointerDown(screen.getByRole("button", { name: en.settings.title }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: en.updates.menu }));
  expect(checkNow).toHaveBeenCalledWith(true);
});

test("the settings menu marks Dark and switches to Light", async () => {
  localStorage.removeItem("nexum.theme");
  render(
    <TooltipProvider>
      <Rail />
    </TooltipProvider>,
  );
  const openMenu = () =>
    fireEvent.pointerDown(screen.getByRole("button", { name: en.settings.title }), {
      button: 0,
      ctrlKey: false,
    });
  openMenu();
  expect(await screen.findByRole("menuitemradio", { name: en.settings.dark })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  fireEvent.click(screen.getByRole("menuitemradio", { name: en.settings.light }));
  expect(document.documentElement.dataset.theme).toBe("light");
  openMenu();
  expect(await screen.findByRole("menuitemradio", { name: en.settings.light })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  localStorage.removeItem("nexum.theme");
});
