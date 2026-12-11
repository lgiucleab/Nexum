/**
 * Tests for the Settings page: the section nav, the profile avatar and photo
 * link, and the sections that took over the rail's old gear menu (theme,
 * language, updates, shared config and setup).
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Profile } from "../../lib/api";
import type { SectionId } from "../../stores/settings";

let profile: Profile;
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<object>()),
  profileGet: async () => profile,
  sharedConfigStatus: async () => ({ items: [], targets: [], hooks: [] }),
}));
vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
const { default: en } = await import("../../i18n/en.json");
const { useSettings } = await import("../../stores/settings");
const { useApp, initialState } = await import("../../stores/app");
const { useUpdates } = await import("../updates/store");
const { useSetup } = await import("../../stores/setup");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { Rail } = await import("../accounts/Rail");
const { SettingsPage } = await import("./SettingsPage");
const { initials } = await import("./sections/Profile");

const base: Profile = {
  name: null,
  email: null,
  photo: null,
  source: "none",
  needsSignInAgain: false,
};

beforeEach(() => {
  profile = { ...base };
  useApp.setState({ ...initialState });
  useSettings.setState({ open: true, section: "profile", profile: null });
});

/** Renders the page on `section`. */
const page = (section: SectionId) => {
  useSettings.setState({ section });
  return render(<SettingsPage />);
};

test("renders nine sections", () => {
  page("about");
  const nav = screen.getByRole("tablist", { name: en.settings.title });
  const items = within(nav).getAllByRole("tab");
  expect(items.map((i) => i.textContent)).toEqual(Object.values(en.settings.sections));
  for (const i of items) expect(i.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  // Only the active section's icon takes the accent color.
  const about = within(nav).getByRole("tab", { name: en.settings.sections.about });
  expect(about.querySelector("svg")).toHaveClass("text-primary");
  expect(items[0].querySelector("svg")).not.toHaveClass("text-primary");
});

test("avatar falls back to initials", async () => {
  profile = { ...base, name: "Ada Lovelace" };
  render(
    <TooltipProvider>
      <Rail />
    </TooltipProvider>,
  );
  const avatar = screen.getByRole("button", { name: en.settings.open });
  expect(await within(avatar).findByText("AL")).toBeInTheDocument();
  expect(initials(null, "ada@example.com")).toBe("A");
  expect(initials("  ", null)).toBe("");
});

test("theme section offers system dark light", () => {
  localStorage.removeItem("nexum.theme");
  page("appearance");
  const group = screen.getByRole("radiogroup", { name: en.settings.theme });
  expect(
    within(group)
      .getAllByRole("radio")
      .map((r) => r.textContent),
  ).toEqual([en.settings.system, en.settings.dark, en.settings.light]);
  // Dark is the default; picking Light applies it and moves the mark.
  expect(screen.getByRole("radio", { name: en.settings.dark })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  fireEvent.click(screen.getByRole("radio", { name: en.settings.light }));
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(screen.getByRole("radio", { name: en.settings.light })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  localStorage.removeItem("nexum.theme");
});

test("language section marks the language in use", () => {
  page("language");
  expect(screen.getByRole("radio", { name: en.settings.en })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  expect(screen.getByRole("radio", { name: en.settings.es })).toHaveAttribute(
    "aria-checked",
    "false",
  );
});

test("accounts section has shared config and open setup", () => {
  const show = vi.fn();
  useSetup.setState({ show });
  page("accounts");
  expect(screen.getByText(en.shared.title)).toBeInTheDocument();
  expect(screen.getByText(en.shared.from)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: en.setup.openFromSettings }));
  expect(show).toHaveBeenCalled();
});

test("updates section checks for updates", () => {
  const checkNow = vi.fn(async () => {});
  useUpdates.setState({ checkNow });
  page("updates");
  fireEvent.click(screen.getByRole("button", { name: en.updates.menu }));
  expect(checkNow).toHaveBeenCalledWith(true);
});

test("sign in again link when needed", async () => {
  profile = { ...base, name: "Ada", needsSignInAgain: true };
  page("profile");
  const link = await screen.findByRole("button", { name: en.settings.profile.signInAgain });
  await act(async () => fireEvent.click(link));
  expect(useSettings.getState().section).toBe("sync");
});

test("no sign in again link otherwise", async () => {
  profile = { ...base, name: "Ada" };
  page("profile");
  expect(await screen.findByText("Ada")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: en.settings.profile.signInAgain })).toBeNull();
});
