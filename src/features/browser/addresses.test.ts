/** Tests for collecting each project's dev-server addresses from its terminals' output. */
import { expect, test, vi } from "vitest";

/** The watcher the code under test registered with the (mocked) registry. */
let watcher: (key: string, text: string) => void = () => {};
vi.mock("../terminals/registry", () => ({
  terminals: {
    watch: (fn: typeof watcher) => {
      watcher = fn;
      return () => {};
    },
    subscribe: () => () => {},
    isRunning: () => false,
  },
}));
const { useApp, initialState } = await import("../../stores/app");
const { watchAddresses } = await import("./addresses");

test("addresses printed by a project's saved commands, shells and panel shells become its chips", () => {
  useApp.setState({
    ...initialState,
    commands: { p1: [{ id: "c1", projectId: "p1", command: "bun run dev", createdAt: 1 }] },
    terminalsByProject: { p2: [{ id: "t1" }] },
    sessions: { p1: [{ id: "s1", projectId: "p1" } as never] },
  });
  watchAddresses();
  watcher(
    "command:c1",
    "  \x1b[32m➜\x1b[39m  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\n",
  );
  watcher("terminal:t1", "listening on http://127.0.0.1:3000\n");
  watcher("panel:s:s1:t1", "storybook at http://[::1]:6006/\n");
  watcher("panel:p:p2:t2", "http://localhost:4000/\n");
  // The app's own address (jsdom's origin here) and a CLI view never become chips.
  watcher("command:c1", `${window.location.origin}/\n`);
  watcher("cli:s1", "http://localhost:9999/\n");
  watcher("command:c1", "again http://localhost:5173/\n");
  const { addresses } = useApp.getState();
  expect(addresses.p1).toEqual([
    { url: "http://localhost:5173/", source: "bun run dev" },
    { url: "http://[::1]:6006/", source: null },
  ]);
  expect(addresses.p2.map((a) => a.url)).toEqual([
    "http://localhost:4000/",
    "http://127.0.0.1:3000/",
  ]);
});
