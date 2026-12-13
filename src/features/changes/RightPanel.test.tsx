/** Tests for the right panel: its menu, the shortcuts, and the file preview. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";

vi.mock("./AgentTab", () => ({ AgentTab: () => <p data-testid="agent" /> }));
vi.mock("./ChangesTab", () => ({ ChangesTab: () => <p data-testid="changes" /> }));
vi.mock("./FilesTab", () => ({ FilesTab: () => <p data-testid="files" /> }));
vi.mock("./PanelTerminal", () => ({ PanelTerminal: () => <p data-testid="terminal" /> }));
vi.mock("../browser/BrowserTab", () => ({ BrowserTab: () => <p data-testid="browser" /> }));
vi.mock("./FilePreview", () => ({ FilePreview: () => <p data-testid="preview" /> }));
const { useApp, initialState } = await import("../../stores/app");
const { RightPanel } = await import("./RightPanel");
const { usePanel } = await import("../../stores/panel");
const { TooltipProvider } = await import("../../components/ui/tooltip");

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
  useApp.setState({ ...initialState, activeProject: "p1", rightPanel: true, rightTab: "changes" });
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
  expect(row(en.changes.changes)).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(row(en.changes.agent));
  expect(screen.getByTestId("agent")).toBeInTheDocument();
});

test.each([
  ["d", true, "changes", "changes"],
  ["b", true, "browser", "browser"],
  ["f", true, "files", "files"],
  ["j", false, "terminal", "terminal"],
] as const)(
  "the %s shortcut opens its item, and closes the panel there",
  (key, shift, tab, body) => {
    useApp.setState({ rightPanel: false, rightTab: "agent" });
    const { container } = render(<RightPanel />);
    press(key, shift);
    expect(useApp.getState().rightTab).toBe(tab);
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

test("showChanges selects Changes even when the panel is open on another item", () => {
  render(<RightPanel />);
  fireEvent.click(row(en.changes.files));
  expect(row(en.changes.files)).toHaveAttribute("aria-pressed", "true");
  act(() => useApp.getState().showChanges());
  expect(row(en.changes.changes)).toHaveAttribute("aria-pressed", "true");
});

test("a preview replaces the item's content without leaving the work screen", () => {
  render(<RightPanel />);
  fireEvent.click(row(en.changes.files));
  act(() => useApp.getState().openPreview({ projectId: "p1" }, "src/a.ts"));
  expect(screen.getByTestId("preview")).toBeInTheDocument();
  expect(screen.queryByTestId("files")).toBeNull();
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

test("closing slides the panel shut and keeps its content until the slide ends", () => {
  vi.useFakeTimers();
  const { container } = render(<RightPanel />);
  const aside = container.querySelector("aside")!;
  expect(aside).toHaveClass("transition-[width]");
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
  expect(b).toHaveClass("h-7", "w-7", "hover:bg-muted");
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
