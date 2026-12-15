/** Tests for collapsing the sessions sidebar: the buttons, ⌘B / Ctrl+B, and persistence. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { isMac } from "../../lib/platform";
import { setWidth } from "../../test/width";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
vi.mock("./MessageHits", () => ({ MessageHits: () => null }));

const { default: en } = await import("../../i18n/en.json");
const { useApp, initialState } = await import("../../stores/app");
const { useSidebar } = await import("../../stores/sidebar");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { Sidebar } = await import("./Sidebar");
const { ChatHeader } = await import("../chat/ChatHeader");
const { WindowButtons } = await import("../shell/WindowButtons");
const { useSidebarShortcut } = await import("./SidebarToggle");

const TITLE = "Chat";

/** Sidebar plus a chat header, with the shortcut listener mounted. */
function Harness() {
  useSidebarShortcut();
  return (
    <TooltipProvider>
      <WindowButtons work />
      <Sidebar />
      <ChatHeader
        client="claude"
        projectName=""
        title={TITLE}
        account={undefined}
        branch={null}
        viewSwitch={null}
      />
    </TooltipProvider>
  );
}

beforeEach(() => {
  setWidth(1400);
  localStorage.clear();
  useSidebar.setState({ collapsed: false });
  useApp.setState({ ...initialState, ready: "ok" });
});

/** A ⌘B / Ctrl+B keydown dispatched from `el`. */
const modB = (el: Element) => fireEvent.keyDown(el, { key: "b", metaKey: isMac, ctrlKey: !isMac });

test("one fixed button hides and shows the sidebar, its wording following the state", () => {
  render(<Harness />);
  expect(screen.queryByRole("button", { name: en.sidebar.show })).toBeNull();
  const button = screen.getByRole("button", { name: en.sidebar.hide });
  fireEvent.click(button);
  expect(useSidebar.getState().collapsed).toBe(true);
  // The same element: it does not move to another bar.
  expect(screen.getByRole("button", { name: en.sidebar.show })).toBe(button);
  fireEvent.click(button);
  expect(useSidebar.getState().collapsed).toBe(false);
});

test("mod_b_toggles", () => {
  render(<Harness />);
  modB(document.body);
  expect(useSidebar.getState().collapsed).toBe(true);
});

test("shift_mod_b_is_left_to_the_browser_panel", () => {
  render(<Harness />);
  fireEvent.keyDown(document.body, { key: "B", shiftKey: true, metaKey: isMac, ctrlKey: !isMac });
  expect(useSidebar.getState().collapsed).toBe(false);
});

test("ctrl_b_in_terminal_is_not_stolen", () => {
  render(<Harness />);
  const term = document.body.appendChild(document.createElement("div"));
  term.className = "xterm";
  modB(term);
  expect(useSidebar.getState().collapsed).toBe(false);
});

test("stays collapsed after reload", async () => {
  useSidebar.getState().toggle();
  vi.resetModules();
  const fresh = await import("../../stores/sidebar");
  expect(fresh.useSidebar.getState().collapsed).toBe(true);
});
