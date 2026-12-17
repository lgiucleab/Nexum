/** Tests for the right panel: its tabs, the menu, the shortcuts, and the file preview. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";

vi.mock("./AgentTab", () => ({ AgentTab: () => <p data-testid="agent" /> }));
vi.mock("./ChangesTab", () => ({ ChangesTab: () => <p data-testid="changes" /> }));
vi.mock("./FilesTab", () => ({ FilesTab: () => <p data-testid="files" /> }));
vi.mock("./PanelTerminal", () => ({
  PanelTerminal: ({ tabId }: { tabId: string }) => <p data-testid="terminal" data-tab={tabId} />,
}));
vi.mock("../browser/BrowserTab", () => ({ BrowserTab: () => <p data-testid="browser" /> }));
vi.mock("./FilePreview", () => ({ FilePreview: () => <p data-testid="preview" /> }));
const { useApp, initialState, activeTab } = await import("../../stores/app");
const { RightPanel } = await import("./RightPanel");
const { usePanel } = await import("../../stores/panel");
const { TooltipProvider } = await import("../../components/ui/tooltip");

/** A project's tabs: one menu tab, or the given ones (the first shown). */
const tabs = (...kinds: string[]) => {
  const list = (kinds.length ? kinds : ["menu"]).map((kind, i) => ({ id: `t${i}`, kind }));
  return { p1: { tabs: list, active: "t0" } } as never;
};
/** A tab's × button. */
const closeButton = (name: string) =>
  screen.getByRole("button", { name: en.changes.closeTab.replace("{{name}}", name) });
/** The tab row's tabs by their labels. */
const tabLabels = () => screen.getAllByRole("tab").map((t) => t.textContent);

/** A menu row by its label (the row's name also holds its info and shortcut). */
const row = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label}`) });

/** Presses a shortcut the way this (non-Mac) test browser sends it: Ctrl, maybe Shift. */
const press = (key: string, shift = false) =>
  act(() => {
    fireEvent.keyDown(document, {
      key: shift ? key.toUpperCase() : key,
      ctrlKey: true,
      shiftKey: shift,
    });
  });

beforeEach(() => {
  localStorage.clear();
  usePanel.setState({ width: 300, resizing: false });
  useApp.setState({ ...initialState, activeProject: "p1", rightPanel: true, panelTabs: tabs() });
});

test("the menu lists Changes with the target's +/− counts, Files, Terminal and Agent", () => {
  useApp.setState({ counts: { p1: { added: 12, removed: 3, untracked: 0 } } });
  render(<RightPanel />);
  expect(row(en.changes.changes)).toHaveTextContent("+12");
  expect(row(en.changes.changes)).toHaveTextContent("−3");
  expect(row(en.changes.changes)).toHaveTextContent("Ctrl+Shift+D");
  expect(row(en.changes.files)).toHaveTextContent("Ctrl+Shift+F");
  expect(row(en.changes.terminal)).toHaveTextContent("Ctrl+J");
  expect(row(en.changes.agent)).toBeInTheDocument();
  // Picking an item fills the new tab.
  fireEvent.click(row(en.changes.agent));
  expect(screen.getByTestId("agent")).toBeInTheDocument();
  expect(tabLabels()).toEqual([en.changes.agent]);
});

test("+ opens a card of the items, a pick adds that tab, and the row switches tabs", async () => {
  useApp.setState({ panelTabs: tabs("changes", "files") });
  render(<RightPanel />);
  expect(screen.getByTestId("changes")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: en.changes.files }));
  expect(screen.getByTestId("files")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: en.changes.newTab }));
  // The card, not a new tab: the row is unchanged until an item is picked.
  expect(screen.getByRole("menu")).toBeInTheDocument();
  expect(screen.getAllByRole("tab", { hidden: true })).toHaveLength(2);
  await userEvent.click(
    screen.getByRole("menuitem", { name: new RegExp(`^${en.changes.browser}`) }),
  );
  expect(tabLabels()).toEqual([en.changes.changes, en.changes.files, en.changes.browser]);
  expect(screen.getByTestId("browser")).toBeInTheDocument();
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
});

test("× and a middle click close tabs; the last one leaves a menu tab", () => {
  useApp.setState({ panelTabs: tabs("changes", "files", "agent") });
  render(<RightPanel />);
  fireEvent.click(closeButton(en.changes.changes));
  // The active tab moves to its neighbour.
  expect(screen.getByTestId("files")).toBeInTheDocument();
  fireEvent(
    screen.getByRole("tab", { name: en.changes.agent }),
    new MouseEvent("auxclick", { bubbles: true, button: 1 }),
  );
  expect(tabLabels()).toEqual([en.changes.files]);
  fireEvent.click(closeButton(en.changes.files));
  expect(tabLabels()).toEqual([en.changes.newTab]);
  expect(row(en.changes.changes)).toBeInTheDocument();
});

test("a long label is shortened and shows the full name on hover", () => {
  useApp.setState({
    panelTabs: {
      p1: {
        tabs: [
          { id: "t0", kind: "preview", target: { projectId: "p1" }, path: "src/a-long-name.ts" },
          { id: "t1", kind: "browser", url: "http://localhost:5173/x", title: null },
        ],
        active: "t0",
      },
    },
  });
  render(<RightPanel />);
  const label = screen.getByText("a-long-name.ts");
  expect(label).toHaveClass("truncate");
  expect(label).toHaveAttribute("title", "src/a-long-name.ts");
  // A page shows its host and port until its title comes.
  expect(screen.getByRole("tab", { name: "localhost:5173" })).toBeInTheDocument();
  act(() => useApp.getState().setBrowserPage("p1", "t1", { title: "Pricing" }));
  expect(screen.getByRole("tab", { name: "Pricing" })).toBeInTheDocument();
});

test("each Terminal tab shows its own shell", () => {
  useApp.setState({ panelTabs: tabs("terminal", "terminal") });
  render(<RightPanel />);
  expect(screen.getByTestId("terminal")).toHaveAttribute("data-tab", "t0");
  fireEvent.click(screen.getAllByRole("tab")[1]);
  expect(screen.getByTestId("terminal")).toHaveAttribute("data-tab", "t1");
});

test.each([
  ["d", true, "changes", "changes"],
  ["b", true, "browser", "browser"],
  ["f", true, "files", "files"],
  ["j", false, "terminal", "terminal"],
] as const)(
  "the %s shortcut opens its item, and closes the panel there",
  (key, shift, tab, body) => {
    useApp.setState({ rightPanel: false, panelTabs: tabs("agent") });
    const { container } = render(<RightPanel />);
    press(key, shift);
    expect(activeTab(useApp.getState()).kind).toBe(tab);
    expect(screen.getByTestId(body)).toBeInTheDocument();
    press(key, shift);
    expect(container.querySelector("aside")).toHaveAttribute("inert");
    expect(useApp.getState().rightPanel).toBe(false);
  },
);

test("Browser sits between Changes and Files with Ctrl+Shift+B", () => {
  render(<RightPanel />);
  const labels = screen.getAllByRole("button").map((b) => b.textContent ?? "");
  const at = (label: string) => labels.findIndex((l) => l.startsWith(label));
  expect(at(en.changes.browser)).toBe(at(en.changes.changes) + 1);
  expect(at(en.changes.files)).toBe(at(en.changes.browser) + 1);
  expect(row(en.changes.browser)).toHaveTextContent("Ctrl+Shift+B");
  fireEvent.click(row(en.changes.browser));
  expect(screen.getByTestId("browser")).toBeInTheDocument();
});

test("showChanges switches to Changes even when the panel is open on another tab", () => {
  useApp.setState({ panelTabs: tabs("files", "changes") });
  render(<RightPanel />);
  act(() => useApp.getState().showChanges());
  expect(screen.getByTestId("changes")).toBeInTheDocument();
});

test("a preview opens in its own tab without leaving the work screen", () => {
  useApp.setState({ panelTabs: tabs("files") });
  render(<RightPanel />);
  act(() => useApp.getState().openPreview({ projectId: "p1" }, "src/a.ts"));
  expect(screen.getByTestId("preview")).toBeInTheDocument();
  expect(screen.queryByTestId("files")).toBeNull();
  expect(tabLabels()).toEqual([en.changes.files, "a.ts"]);
  expect(useApp.getState().screen).toBe("work");
});

test("the panel toggle uses the foreground color when open, never the accent", async () => {
  const { PanelToggle } = await import("./RightPanel");
  render(
    <TooltipProvider>
      <PanelToggle />
    </TooltipProvider>,
  );
  const button = screen.getByRole("button", { name: en.changes.togglePanel });
  expect(button).toHaveAttribute("aria-pressed", "true");
  expect(button.className).toContain("text-foreground");
  expect(button.className).not.toMatch(/text-(primary|attention)/);
});

test("closing shuts the panel at once and drops its content shortly after", () => {
  vi.useFakeTimers();
  useApp.setState({ panelTabs: tabs("changes") });
  const { container } = render(<RightPanel />);
  const aside = container.querySelector("aside")!;
  expect(aside).not.toHaveClass("transition-[width]"); // shuts at once, no slide
  expect(aside).toHaveStyle({ width: "300px" });
  act(() => useApp.setState({ rightPanel: false }));
  // Still drawn while it narrows, but out of reach.
  expect(aside).toHaveStyle({ width: "0px" });
  expect(aside).toHaveAttribute("inert");
  expect(screen.getByTestId("changes")).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(300));
  expect(screen.queryByTestId("changes")).toBeNull();
  act(() => useApp.setState({ rightPanel: true }));
  expect(aside).toHaveStyle({ width: "300px" });
  expect(screen.getByTestId("changes")).toBeInTheDocument();
  vi.useRealTimers();
});

test("the panel button mirrors the sidebar's: same box and the panel-right icon", async () => {
  const { PanelToggle } = await import("./RightPanel");
  render(
    <TooltipProvider>
      <PanelToggle />
    </TooltipProvider>,
  );
  const b = screen.getByRole("button", { name: en.changes.togglePanel });
  expect(b).toHaveClass("h-7", "w-7", "hover:bg-default");
  expect(b.querySelector("svg")).toHaveClass("lucide-panel-right");
});

/** The panel's drag handle on its left edge. */
const handle = () => screen.getByRole("separator", { name: en.changes.resizePanel });

test("dragging the left edge sets the width, within 260px and half the window", () => {
  // jsdom's window is 1024px wide, so at most 512px.
  const { container } = render(<RightPanel />);
  const aside = container.querySelector("aside")!;
  fireEvent.mouseDown(handle(), { clientX: 700, button: 0 });
  expect(usePanel.getState().resizing).toBe(true);
  // No slide while dragging: the edge follows the pointer.
  expect(aside.className).toContain("transition-none");
  fireEvent.mouseMove(window, { clientX: 600 });
  expect(usePanel.getState().width).toBe(400);
  expect(aside).toHaveStyle({ width: "400px" });
  fireEvent.mouseMove(window, { clientX: 0 });
  expect(usePanel.getState().width).toBe(512);
  fireEvent.mouseMove(window, { clientX: 1000 });
  expect(usePanel.getState().width).toBe(260);
  fireEvent.mouseUp(window);
  expect(usePanel.getState().resizing).toBe(false);
  expect(localStorage.getItem("nexum.rightPanelWidth")).toBe("260");
});

test("a double-click on the edge resets 300px, and arrow keys step 16px", () => {
  usePanel.setState({ width: 450 });
  render(<RightPanel />);
  expect(handle()).toHaveAttribute("aria-valuenow", "450");
  expect(handle()).toHaveAttribute("aria-valuemin", "260");
  expect(handle()).toHaveAttribute("aria-valuemax", "512");
  fireEvent.doubleClick(handle());
  expect(usePanel.getState().width).toBe(300);
  fireEvent.keyDown(handle(), { key: "ArrowLeft" });
  expect(usePanel.getState().width).toBe(316);
  fireEvent.keyDown(handle(), { key: "ArrowRight" });
  fireEvent.keyDown(handle(), { key: "ArrowRight" });
  expect(usePanel.getState().width).toBe(284);
});

test("the slide opens to the stored width and closes to nothing", () => {
  usePanel.setState({ width: 380 });
  const { container } = render(<RightPanel />);
  const aside = container.querySelector("aside")!;
  expect(aside).toHaveStyle({ width: "380px" });
  // The content keeps its width while the aside slides, so nothing reflows.
  expect(aside.querySelector("[data-panel-content]")).toHaveStyle({ width: "380px" });
  act(() => useApp.setState({ rightPanel: false }));
  expect(aside).toHaveStyle({ width: "0px" });
});

test("the + card and the menu list Side chat, then Background tasks, below a divider", async () => {
  render(<RightPanel />);
  expect(row(en.changes.sidechat)).toHaveTextContent("Ctrl+;");
  // Background tasks has no shortcut.
  expect(row(en.changes.tasks)).not.toHaveTextContent("Ctrl");
  await userEvent.click(screen.getByRole("button", { name: en.changes.newTab }));
  const menu = screen.getByRole("menu");
  const children = Array.from(menu.children);
  const side = screen.getByRole("menuitem", { name: new RegExp(`^${en.changes.sidechat}`) });
  const tasks = screen.getByRole("menuitem", { name: new RegExp(`^${en.changes.tasks}`) });
  expect(side).toHaveTextContent("Ctrl+;");
  // The last two items, right after the divider.
  const [divider, ...last] = children.slice(-3);
  expect(last).toEqual([side, tasks]);
  expect(divider).toHaveAttribute("role", "separator");
});
