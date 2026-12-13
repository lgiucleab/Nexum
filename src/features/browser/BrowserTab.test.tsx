/** Tests for the right panel's Browser: the native webview's placement, the address field, chips and Run. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";

/** Browser API calls the tab made, in order: [name, first argument]. */
const calls: [string, unknown][] = [];
/** The page-address listener the tab registered. */
let reported: (e: { payload: { url: string; project: string } }) => void = () => {};
vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_name: string, fn: typeof reported) => {
    reported = fn;
    return () => {};
  },
}));
vi.mock("../../lib/api", async (real) => ({
  ...(await real<object>()),
  openLink: async (url: string) => void calls.push(["openLink", url]),
  browserOpen: async (url: string, _rect: unknown, project: string) =>
    void calls.push(["open", `${project} ${url}`]),
  browserBounds: async (rect: unknown) => void calls.push(["bounds", rect]),
  browserHide: async () => void calls.push(["hide", null]),
  browserGo: async (action: string) => void calls.push(["go", action]),
}));
const { useApp, initialState } = await import("../../stores/app");
const { BrowserTab: Tab } = await import("./BrowserTab");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { usePanel } = await import("../../stores/panel");

/** The Browser with the tooltip context the app gives it. */
const BrowserTab = () => (
  <TooltipProvider>
    <Tab />
  </TooltipProvider>
);

const dev = { id: "c1", projectId: "p1", command: "bun run dev", createdAt: 1 };
const book = { id: "c2", projectId: "p1", command: "bun run storybook", createdAt: 2 };
const runCommand = vi.fn(async () => {});

beforeEach(() => {
  calls.length = 0;
  runCommand.mockClear();
  useApp.setState({ ...initialState, activeProject: "p1", rightPanel: true, runCommand });
});

/** The addresses loaded, each tagged in the call with the project it was for (here always p1). */
const opened = () =>
  calls.filter(([n]) => n === "open").map(([, u]) => (u as string).replace(/^p1 /, ""));
const last = () => calls[calls.length - 1]?.[0];
const address = () => screen.getByRole("textbox", { name: en.browser.address });
/** Types `text` in the address field and presses Enter. */
const go = (text: string) => {
  fireEvent.change(address(), { target: { value: text } });
  fireEvent.submit(address());
};

test("loads the newest address once the panel has settled, and a chip click loads another", async () => {
  useApp.setState({
    addresses: {
      p1: [
        { url: "http://localhost:6006/", source: "bun run storybook" },
        { url: "http://localhost:5173/", source: "bun run dev" },
      ],
    },
  });
  render(<BrowserTab />);
  // Not while the panel may still be sliding.
  expect(opened()).toEqual([]);
  await waitFor(() => expect(opened()).toEqual(["http://localhost:6006/"]));
  fireEvent.click(screen.getByRole("button", { name: /localhost:5173/ }));
  await waitFor(() =>
    expect(opened()).toEqual(["http://localhost:6006/", "http://localhost:5173/"]),
  );
  expect(screen.getByRole("button", { name: /localhost:5173/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("a typed address gets its scheme; other schemes and the app's own address are refused", async () => {
  render(<BrowserTab />);
  go("example.com");
  await waitFor(() => expect(opened()).toEqual(["https://example.com/"]));
  go("localhost:3001");
  await waitFor(() => expect(opened()).toContain("http://localhost:3001/"));
  for (const bad of ["javascript:alert(1)", "file:///etc/passwd", `${window.location.origin}/`]) {
    go(bad);
    expect(screen.getByText(en.browser.refused)).toBeInTheDocument();
  }
  expect(opened()).toEqual(["https://example.com/", "http://localhost:3001/"]);
  expect(calls.some(([n]) => n === "openLink")).toBe(false);
});

test("the field shows the page's real address, without loading it again", async () => {
  useApp.setState({ browserPick: { p1: "http://localhost:5173/" } });
  render(<BrowserTab />);
  await waitFor(() => expect(opened()).toHaveLength(1));
  act(() => reported({ payload: { url: "http://localhost:5173/pricing", project: "p1" } }));
  expect(address()).toHaveValue("http://localhost:5173/pricing");
  expect(useApp.getState().browserPick.p1).toBe("http://localhost:5173/pricing");
  await new Promise((r) => setTimeout(r, 50));
  expect(opened()).toHaveLength(1);
});

test("a page report that was loaded for another project is dropped", async () => {
  useApp.setState({ browserPick: { p1: "http://localhost:5173/", p2: "http://localhost:4000/" } });
  render(<BrowserTab />);
  await waitFor(() => expect(opened()).toHaveLength(1));
  // The focused project changes while p1's page is still reporting.
  act(() => useApp.setState({ activeProject: "p2" }));
  act(() => reported({ payload: { url: "http://localhost:5173/late", project: "p1" } }));
  expect(useApp.getState().browserPick.p2).toBe("http://localhost:4000/");
  await waitFor(() => expect(calls).toContainEqual(["open", "p2 http://localhost:4000/"]));
  act(() => reported({ payload: { url: "http://localhost:4000/next", project: "p2" } }));
  expect(useApp.getState().browserPick.p2).toBe("http://localhost:4000/next");
});

test("while the panel's edge is dragged, the webview follows on every frame", async () => {
  useApp.setState({ browserPick: { p1: "https://example.com/" } });
  const { container, unmount } = render(<BrowserTab />);
  await waitFor(() => expect(opened()).toHaveLength(1));
  const area = container.querySelector<HTMLElement>("[data-webview-area]")!;
  let left = 700;
  area.getBoundingClientRect = () =>
    ({ left, top: 80, width: 1024 - left, height: 600 }) as DOMRect;
  act(() => usePanel.setState({ resizing: true }));
  const bounds = () => calls.filter(([n]) => n === "bounds").map(([, r]) => (r as { x: number }).x);
  await waitFor(() => expect(bounds()).toContain(700));
  left = 600;
  // No resize event or observer callback: only the per-frame check sees the move.
  await waitFor(() => expect(bounds()).toContain(600));
  const count = bounds().length;
  await new Promise((r) => setTimeout(r, 60));
  // An unchanged rectangle is not sent again.
  expect(bounds().length).toBe(count);
  act(() => usePanel.setState({ resizing: false }));
  unmount();
});

test("the webview hides while a dialog is open and when the tab goes away", async () => {
  useApp.setState({ browserPick: { p1: "https://example.com/" } });
  const { unmount } = render(<BrowserTab />);
  await waitFor(() => expect(opened()).toHaveLength(1));
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.appendChild(dialog);
  await waitFor(() => expect(last()).toBe("hide"));
  dialog.remove();
  await waitFor(() => expect(last()).toBe("bounds"));
  act(() => useApp.setState({ rightPanel: false }));
  await waitFor(() => expect(last()).toBe("hide"));
  act(() => useApp.setState({ rightPanel: true }));
  await waitFor(() => expect(last()).toBe("bounds"));
  unmount();
  expect(last()).toBe("hide");
});

test("back, forward, reload and ↗ act on the page", async () => {
  useApp.setState({ browserPick: { p1: "https://example.com/" } });
  render(<BrowserTab />);
  fireEvent.click(screen.getByRole("button", { name: en.browser.back }));
  fireEvent.click(screen.getByRole("button", { name: en.browser.forward }));
  fireEvent.click(screen.getByRole("button", { name: en.browser.reload }));
  fireEvent.click(screen.getByRole("button", { name: en.browser.openExternal }));
  expect(calls.filter(([n]) => n === "go" || n === "openLink")).toEqual([
    ["go", "back"],
    ["go", "forward"],
    ["go", "reload"],
    ["openLink", "https://example.com/"],
  ]);
});

test("with no address, Run starts the only saved command", () => {
  useApp.setState({ commands: { p1: [dev] } });
  render(<BrowserTab />);
  fireEvent.click(screen.getByRole("button", { name: en.browser.run }));
  expect(runCommand).toHaveBeenCalledWith("c1");
});

test("with several saved commands, Run offers a menu of them", async () => {
  useApp.setState({ commands: { p1: [dev, book] } });
  render(<BrowserTab />);
  const run = screen.getByRole("button", { name: en.browser.run });
  // Radix opens its menu on pointer down (and on Enter from the keyboard).
  await act(async () => {
    fireEvent.keyDown(run, { key: "Enter" });
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "bun run storybook" }));
  expect(runCommand).toHaveBeenCalledWith("c2");
});

test("with no saved command, Add a command opens the project's command dialog", () => {
  render(<BrowserTab />);
  expect(screen.queryByRole("button", { name: en.browser.run })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: en.browser.addCommand }));
  expect(screen.getByText(en.sidebar.addCommandTitle)).toBeInTheDocument();
});
