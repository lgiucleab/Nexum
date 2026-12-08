/** Tests for the terminal queue: one run per account, in order, with exit codes. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Account, RunResult } from "../../lib/api";

/** Every marketTerminal call. */
const opened: unknown[][] = [];
vi.mock("../../lib/api", () => ({
  marketTerminal: async (...args: unknown[]) => {
    opened.push(args);
    return "pty";
  },
}));
/** The live fake terminal's exit callback. */
const term = { exit: (() => {}) as (code: number | null) => void };
vi.mock("../../components/Terminal", async () => {
  const { useEffect } = await import("react");
  return {
    Terminal: ({
      open,
      onExit,
    }: {
      open: (c: number, r: number, ch: unknown) => Promise<string>;
      onExit: (code: number | null) => void;
    }) => {
      useEffect(() => {
        void open(80, 24, {});
        term.exit = onExit;
      }, [open, onExit]);
      return null;
    },
  };
});

await import("../../i18n");
const { TerminalQueueDialog } = await import("./TerminalQueueDialog");

const acct = (id: string, name: string): Account => ({
  id,
  client: "gemini",
  name,
  color: "#6b8afd",
  configDir: null,
  icon: null,
  createdAt: 1,
});
const accounts = [acct("g1", "Work"), acct("g2", "Personal")];

beforeEach(() => {
  opened.length = 0;
});

test("queue runs accounts one after another and records exit codes", async () => {
  let done: RunResult[] | null = null;
  render(
    <TerminalQueueDialog
      accounts={accounts}
      action={{ kind: "install", id: "https://example.com/ext" }}
      onDone={(r) => (done = r)}
    />,
  );
  await vi.waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0][0]).toBe("g1");
  term.exit(0);
  fireEvent.click(await screen.findByRole("button", { name: "Next: Personal" }));
  await vi.waitFor(() => expect(opened).toHaveLength(2));
  expect(opened[1][0]).toBe("g2");
  term.exit(1);
  fireEvent.click(await screen.findByRole("button", { name: "Done" }));
  expect(done!.map((r) => [r.accountId, r.ok])).toEqual([
    ["g1", true],
    ["g2", false],
  ]);
});

test("closing the queue early records the rest as not run", async () => {
  let done: RunResult[] | null = null;
  render(
    <TerminalQueueDialog
      accounts={accounts}
      action={{ kind: "install", id: "https://example.com/ext" }}
      onDone={(r) => (done = r)}
    />,
  );
  await vi.waitFor(() => expect(opened).toHaveLength(1));
  term.exit(0);
  await screen.findByRole("button", { name: "Next: Personal" });
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await vi.waitFor(() => expect(done).not.toBeNull());
  expect(done!.map((r) => [r.accountId, r.ok, r.message])).toEqual([
    ["g1", true, ""],
    ["g2", false, "Not run"],
  ]);
});

test("escape does not close a queue while a run is going", async () => {
  let done: RunResult[] | null = null;
  render(
    <TerminalQueueDialog
      accounts={accounts}
      action={{ kind: "install", id: "https://example.com/ext" }}
      onDone={(r) => (done = r)}
    />,
  );
  await vi.waitFor(() => expect(opened).toHaveLength(1));
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  expect(done).toBeNull();
});
