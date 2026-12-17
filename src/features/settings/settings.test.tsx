/**
 * Tests for the Settings page: the section nav, the profile avatar and photo
 * link, and the sections that took over the rail's old gear menu (theme,
 * language, updates, shared config and setup).
 */
import userEvent from "@testing-library/user-event";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Profile } from "../../lib/api";
import type { SectionId } from "../../stores/settings";

let profile: Profile;
let saved: [string, string][] = [];
let editors: { id: string; name: string }[] = [];
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<object>()),
  profileGet: async () => profile,
  profileSetNames: async (fullName: string, alias: string) => {
    saved.push([fullName, alias]);
    profile = { ...profile, name: fullName.trim() || null, alias: alias.trim() || null };
  },
  listEditors: async () => editors,
  sharedConfigStatus: async () => ({ items: [], targets: [], hooks: [] }),
  syncMergeCandidates: async () => [{ kind: "project", local: "l", remote: "r", name: "nexum" }],
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "9.8.7" }));
vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
const { default: en } = await import("../../i18n/en.json");
const { forgetEditors } = await import("../sidebar/OpenInEditor");
const { useSettings } = await import("../../stores/settings");
const { useApp, initialState } = await import("../../stores/app");
const { useUpdates } = await import("../updates/store");
const { useSetup } = await import("../../stores/setup");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { ProfileMenu } = await import("../sidebar/ProfileMenu");
const { SettingsWindow } = await import("./SettingsWindow");
const { initials } = await import("./sections/Profile");
const { useSync, initialSync } = await import("../../stores/sync");
const { account } = await import("../panes/testing");
const { setWidth } = await import("../../test/width");

const synced = {
  configured: true,
  signedIn: true,
  email: "user@example.com",
  enabled: true,
  deviceReady: true,
  accountHasData: null,
  syncUrl: "https://sync.example.dev",
};

const base: Profile = {
  name: null,
  alias: null,
  email: null,
  photo: null,
  source: "none",
  needsSignInAgain: false,
};

beforeEach(() => {
  profile = { ...base };
  forgetEditors();
  useApp.setState({ ...initialState });
  useSettings.setState({ open: true, section: "profile", profile: null });
});

/** Renders the open window on `section`. */
const page = (section: SectionId) => {
  useSettings.setState({ open: true, section });
  return render(<SettingsWindow />);
};

test("lists every section in groups, the active one marked", () => {
  page("about");
  const nav = screen.getByRole("navigation", { name: en.settings.title });
  const items = within(nav).getAllByRole("button");
  expect(items.map((i) => i.textContent).sort()).toEqual(
    // Language has no section of its own: it sits in Appearance (the label stays for the profile menu).
    Object.values(en.settings.sections)
      .filter((l) => l !== en.settings.sections.language)
      .sort(),
  );
  for (const i of items) expect(i.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  // Only the active section's icon takes the accent color.
  const about = within(nav).getByRole("button", { name: en.settings.sections.about });
  expect(about).toHaveAttribute("aria-current", "page");
  expect(about.querySelector("svg")).toHaveClass("text-primary");
  expect(items[0].querySelector("svg")).not.toHaveClass("text-primary");
});

test("search narrows the section list", () => {
  page("profile");
  const nav = screen.getByRole("navigation", { name: en.settings.title });
  fireEvent.change(within(nav).getByRole("textbox", { name: en.settings.search }), {
    target: { value: "plug" },
  });
  expect(
    within(nav)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual([en.settings.sections.plugins]);
  fireEvent.change(within(nav).getByRole("textbox", { name: en.settings.search }), {
    target: { value: "zzz" },
  });
  expect(within(nav).getByText(en.settings.noMatch)).toBeInTheDocument();
});

test("closing the window clears the open flag", () => {
  page("profile");
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(useSettings.getState().open).toBe(false);
});

test("at phone width the section list is its own screen, with a back button from a section", () => {
  const original = window.matchMedia;
  setWidth(375);
  try {
    page("profile");
    const nav = screen.getByRole("navigation", { name: en.settings.title });
    const heading = () => screen.queryByRole("heading", { name: en.settings.sections.about });
    expect(heading()).toBeNull();
    fireEvent.click(within(nav).getByRole("button", { name: en.settings.sections.about }));
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(heading()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: en.settings.back }));
    expect(screen.getByRole("navigation", { name: en.settings.title })).toBeInTheDocument();
    expect(heading()).toBeNull();
  } finally {
    window.matchMedia = original;
  }
});

test("avatar falls back to initials", async () => {
  profile = { ...base, name: "Ada Lovelace" };
  render(
    <TooltipProvider>
      <ProfileMenu />
    </TooltipProvider>,
  );
  const avatar = screen.getByRole("button", { name: en.profileMenu.open });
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

test("Appearance holds the language and marks the one in use", () => {
  page("appearance");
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

test("sync section refreshes on mount and is seen as open until it unmounts", async () => {
  const refresh = vi.fn(async () => {});
  useSync.setState({ ...initialSync, status: synced, refresh });
  const { unmount } = page("sync");
  expect(refresh).toHaveBeenCalled();
  expect(useSync.getState().pageOpen).toBe(true);
  unmount();
  expect(useSync.getState().pageOpen).toBe(false);
});

test("a merge while the sync section is open shows it there, not in a dialog", async () => {
  useSync.setState({ ...initialSync, status: synced, refresh: async () => {} });
  page("sync");
  await act(() => useSync.getState().loadMerge());
  expect(useSync.getState().mergePairs).toHaveLength(1);
  expect(useSync.getState().dialogOpen).toBe(false);
});

test("the sync section has no Done button", () => {
  useSync.setState({ ...initialSync, status: synced, refresh: async () => {} });
  page("sync");
  expect(screen.getByRole("button", { name: en.sync.deleteData })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: en.sync.done })).toBeNull();
});

test("accounts section lists each account and offers edit and remove", async () => {
  const removeAccount = vi.fn(async () => {});
  const other = { ...account, id: "a2", name: "Personal", color: "#22c55e" };
  useApp.setState({ accounts: [account, other], removeAccount });
  page("accounts");
  const list = screen.getByRole("list", { name: en.settings.sections.accounts });
  const rows = within(list).getAllByRole("listitem");
  // Two accounts and the "Add account" row.
  expect(rows).toHaveLength(3);
  expect(within(rows[0]).getByText(account.name)).toBeInTheDocument();
  expect(within(rows[1]).getByText("Personal")).toBeInTheDocument();
  const menu = (name: string) =>
    fireEvent.pointerDown(screen.getByRole("button", { name: `${name} options` }), {
      button: 0,
      ctrlKey: false,
    });
  menu("Personal");
  fireEvent.click(await screen.findByRole("menuitem", { name: en.accounts.remove }));
  expect(removeAccount).toHaveBeenCalledWith("a2");
  menu(account.name);
  fireEvent.click(await screen.findByRole("menuitem", { name: en.accounts.edit }));
  expect(await screen.findByRole("dialog", { name: en.accounts.editTitle })).toBeInTheDocument();
});

test("about shows the app version", async () => {
  page("about");
  expect(await screen.findByText(/9\.8\.7/)).toBeInTheDocument();
});

/** Opens the Delete account dialog from the Profile section. */
const openDelete = async () => {
  page("profile");
  fireEvent.click(await screen.findByRole("button", { name: en.settings.deleteAccount.button }));
  return screen.findByRole("alertdialog");
};

test("delete account stays disabled until 'delete' is typed", async () => {
  useSync.setState({ ...initialSync, status: synced });
  const dialog = await openDelete();
  const confirm = within(dialog).getByRole("button", { name: en.settings.deleteAccount.confirm });
  expect(confirm).toBeDisabled();
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "delete" } });
  expect(confirm).toBeEnabled();
});

test("deleting calls the server and signs out", async () => {
  const del = vi.spyOn(await import("../../lib/api"), "syncDeleteAccount").mockResolvedValue();
  const signOut = vi.spyOn(await import("../../lib/api"), "syncSignOut");
  const status = vi
    .spyOn(await import("../../lib/api"), "syncStatus")
    .mockResolvedValue({ ...synced, signedIn: false, email: null, enabled: false });
  useSync.setState({ ...initialSync, status: synced });
  const dialog = await openDelete();
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "delete" } });
  await act(async () =>
    fireEvent.click(
      within(dialog).getByRole("button", { name: en.settings.deleteAccount.confirm }),
    ),
  );
  expect(del).toHaveBeenCalled();
  expect(signOut).not.toHaveBeenCalled();
  expect(useSync.getState().status?.signedIn).toBe(false);
  expect(useSync.getState().signInNotice).toBeNull();
  del.mockRestore();
  status.mockRestore();
});

test("a failed delete shows the error and keeps the user signed in", async () => {
  const del = vi
    .spyOn(await import("../../lib/api"), "syncDeleteAccount")
    .mockRejectedValue({ code: "sync.network", message: "" });
  useSync.setState({ ...initialSync, status: synced });
  const dialog = await openDelete();
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "delete" } });
  await act(async () =>
    fireEvent.click(
      within(dialog).getByRole("button", { name: en.settings.deleteAccount.confirm }),
    ),
  );
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(en.errors.sync.network);
  expect(useSync.getState().status?.signedIn).toBe(true);
  del.mockRestore();
});

test("no delete row when signed out", async () => {
  useSync.setState({ ...initialSync, status: { ...synced, signedIn: false } });
  page("profile");
  await screen.findByText(en.settings.profile.noName);
  expect(screen.queryByRole("button", { name: en.settings.deleteAccount.button })).toBeNull();
});

test("editor section lists editors and saves the choice", async () => {
  editors = [
    { id: "cursor", name: "Cursor" },
    { id: "zed", name: "Zed" },
  ];
  page("editor");
  // Wait for the editor list to load, so the click lands on the final select.
  await screen.findAllByText("Cursor");
  // The nav also has an "Editor" button; the picker is the one that opens a list box.
  const picker = screen
    .getAllByRole("button")
    .find((b) => b.getAttribute("aria-haspopup") === "listbox");
  await userEvent.click(picker!);
  await userEvent.click(await screen.findByRole("option", { name: "Zed" }));
  expect(localStorage.getItem("nexum.editor")).toBe("zed");
});

test("editor section says when no editor is found", async () => {
  editors = [];
  page("editor");
  expect(await screen.findByText("No code editor found on this computer.")).toBeInTheDocument();
});

test("the alias is saved on leaving its field and replaces the name at the bottom of the sidebar", async () => {
  saved = [];
  profile = { ...base, name: "Ada Lovelace" };
  page("profile");
  const alias = await screen.findByRole("textbox", { name: en.settings.profile.alias });
  fireEvent.blur(alias);
  expect(saved).toEqual([]); // unchanged: nothing to save
  fireEvent.change(alias, { target: { value: "Ada" } });
  fireEvent.blur(alias);
  expect(saved).toEqual([["Ada Lovelace", "Ada"]]);
  await waitFor(() => expect(useSettings.getState().profile?.alias).toBe("Ada"));
});
