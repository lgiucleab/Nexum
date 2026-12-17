/** Tests for the sidebar's profile button and menu, and Settings › Accounts (the old rail's job). */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { ProfileMenu } = await import("./ProfileMenu");
const { AccountsSection } = await import("../settings/sections/Accounts");
const { AboutSection } = await import("../settings/sections/About");
const { account } = await import("../panes/testing");
const { default: en } = await import("../../i18n/en.json");
const { useSettings } = await import("../../stores/settings");

beforeEach(() => useApp.setState({ ...initialState, accounts: [account] }));

/** Opens a Radix dropdown the way a mouse does. */
const press = (el: HTMLElement) => fireEvent.pointerDown(el, { button: 0, ctrlKey: false });

test("the profile button shows the user's name and opens Settings from its menu", async () => {
  useSettings.setState({
    open: false,
    section: "about",
    profile: {
      name: "Ada Lovelace",
      alias: "Ada",
      email: null,
      photo: null,
      source: "own",
      needsSignInAgain: false,
    },
    loadProfile: async () => {},
  });
  render(<ProfileMenu />);
  const button = screen.getByRole("button", { name: en.profileMenu.open });
  expect(button).toHaveTextContent("Ada");
  expect(button).not.toHaveTextContent("Lovelace");
  press(button);
  fireEvent.click(await screen.findByRole("menuitem", { name: /Settings/ }));
  expect(useSettings.getState().open).toBe(true);
});

test("the menu holds only the main items; the rest lives in Settings", async () => {
  useSettings.setState({ open: false, loadProfile: async () => {} });
  render(<ProfileMenu />);
  press(screen.getByRole("button", { name: en.profileMenu.open }));
  await screen.findByRole("menuitem", { name: /Settings/ });
  for (const kept of [
    en.profileMenu.usage,
    en.settings.sections.language,
    en.profileMenu.help,
    en.profileMenu.feedback,
  ]) {
    expect(screen.getByRole("menuitem", { name: kept })).toBeInTheDocument();
  }
  for (const gone of [
    en.settings.sections.limits,
    en.settings.sections.plugins,
    en.profileMenu.more,
  ]) {
    expect(screen.queryByRole("menuitem", { name: gone })).toBeNull();
  }
});

test("Settings › About links to the docs, problem reports and release notes", () => {
  render(<AboutSection />);
  for (const name of [
    en.profileMenu.docs,
    en.profileMenu.reportProblem,
    en.profileMenu.releaseNotes,
  ]) {
    expect(screen.getByRole("button", { name })).toBeInTheDocument();
  }
});

test("the plan shows beside the name, and Upgrade to Pro only without a subscription", async () => {
  const { useSync } = await import("../../stores/sync");
  const { usePro } = await import("../../stores/pro");
  useSync.setState({ status: { signedIn: true } as never });
  usePro.setState({ plan: { pro: false } as never, load: async () => {} });
  useSettings.setState({ open: false, loadProfile: async () => {} });
  const { unmount } = render(<ProfileMenu />);
  const button = screen.getByRole("button", { name: en.profileMenu.open });
  expect(button).toHaveTextContent(en.profileMenu.planFree);
  press(button);
  expect(await screen.findByRole("menuitem", { name: en.profileMenu.upgrade })).toBeInTheDocument();
  unmount();
  usePro.setState({ plan: { pro: true } as never });
  render(<ProfileMenu />);
  const pro = screen.getByRole("button", { name: en.profileMenu.open });
  expect(pro).toHaveTextContent(en.profileMenu.planPro);
  press(pro);
  await screen.findByRole("menuitem", { name: /Settings/ });
  expect(screen.queryByRole("menuitem", { name: en.profileMenu.upgrade })).toBeNull();
});

test("⌘, opens Settings", () => {
  useSettings.setState({ open: false, loadProfile: async () => {} });
  render(<ProfileMenu />);
  fireEvent.keyDown(document, { key: ",", metaKey: true, ctrlKey: true });
  expect(useSettings.getState().open).toBe(true);
});

test("an account without a login here offers Sign in in Settings › Accounts", () => {
  // A synced account arrives with no login on this device.
  useApp.setState({ status: { a1: { signedIn: false, method: null } } });
  render(
    <TooltipProvider>
      <AccountsSection />
    </TooltipProvider>,
  );
  expect(screen.getByRole("button", { name: en.accounts.signInHere })).toBeInTheDocument();
});

test("an account with no limits reading yet does not claim 0%", () => {
  useApp.setState({ status: { a1: { signedIn: true, method: null } }, usage: { a1: null } });
  render(
    <TooltipProvider>
      <AccountsSection />
    </TooltipProvider>,
  );
  expect(screen.queryAllByText(/0%/)).toHaveLength(0);
});
