/** Tests for the right panel's Browser: chips, the frame and its guard, the address field and Run. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";

const opened: string[] = [];
vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
vi.mock("../../lib/api", async (real) => ({
  ...(await real<object>()),
  openLink: async (url: string) => void opened.push(url),
}));
const { useApp, initialState } = await import("../../stores/app");
const { BrowserTab: Tab } = await import("./BrowserTab");
const { TooltipProvider } = await import("../../components/ui/tooltip");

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
  opened.length = 0;
  runCommand.mockClear();
  useApp.setState({ ...initialState, activeProject: "p1", runCommand });
});

const frame = () => document.querySelector("iframe");
const address = () => screen.getByRole("textbox", { name: en.browser.address });
/** Types `text` in the address field and presses Enter. */
const go = (text: string) => {
  fireEvent.change(address(), { target: { value: text } });
  fireEvent.submit(address());
};

test("shows the newest address in a sandboxed frame, and a chip click shows another", () => {
  useApp.setState({
    addresses: {
      p1: [
        { url: "http://localhost:6006/", source: "bun run storybook" },
        { url: "http://localhost:5173/", source: "bun run dev" },
      ],
    },
  });
  render(<BrowserTab />);
  expect(frame()).toHaveAttribute("src", "http://localhost:6006/");
  // Exactly these tokens: no top navigation, no popups escaping the sandbox.
  expect(frame()!.getAttribute("sandbox")!.split(" ").sort()).toEqual([
    "allow-forms",
    "allow-popups",
    "allow-same-origin",
    "allow-scripts",
  ]);
  fireEvent.click(screen.getByRole("button", { name: /localhost:5173/ }));
  expect(frame()).toHaveAttribute("src", "http://localhost:5173/");
  expect(screen.getByRole("button", { name: /localhost:5173/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("a typed local address is shown; anything else opens in the system browser instead", () => {
  render(<BrowserTab />);
  go("localhost:3001");
  expect(frame()).toHaveAttribute("src", "http://localhost:3001/");
  for (const bad of [
    "https://example.com",
    "http://example.com:8080",
    "javascript:alert(1)",
    "file:///etc/passwd",
    // jsdom serves this test page from here: the app's own origin.
    `${window.location.origin}/`,
  ]) {
    go(bad);
    expect(frame()).toHaveAttribute("src", "http://localhost:3001/");
    expect(opened[opened.length - 1]).toBe(bad);
  }
  expect(screen.getByText(en.browser.refused)).toBeInTheDocument();
});

test("a stored address that fails the guard never reaches the frame", () => {
  useApp.setState({ browserPick: { p1: `${window.location.origin}/` } });
  render(<BrowserTab />);
  expect(frame()).toBeNull();
});

test("↗ opens the shown address in the system browser", () => {
  useApp.setState({ browserPick: { p1: "http://localhost:5173/" } });
  render(<BrowserTab />);
  fireEvent.click(screen.getByRole("button", { name: en.browser.openExternal }));
  expect(opened).toEqual(["http://localhost:5173/"]);
});

test("with no address, Run starts the only saved command", () => {
  useApp.setState({ commands: { p1: [dev] } });
  render(<BrowserTab />);
  expect(frame()).toBeNull();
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
