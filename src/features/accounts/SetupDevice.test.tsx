/** Tests for the "Set up this device" dialog: one row per account, install, steps and sign-in. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Account, ClientCheck } from "../../lib/api";

/** Every clientsInstall call. */
const installs: unknown[][] = [];
/** When set, clientsInstall rejects with it (the PTY could not start). */
const installError: { next: unknown } = { next: null };
vi.mock("../../lib/api", () => ({
  clientsInstall: async (...args: unknown[]) => {
    installs.push(args);
    if (installError.next) throw installError.next;
    return "pty";
  },
  accountsLogin: async () => "pty",
  accountsStatus: async () => null,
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
      onExit?: (code: number | null) => void;
    }) => {
      useEffect(() => {
        open(80, 24, {}).catch(() => {});
        term.exit = onExit ?? (() => {});
      }, [open, onExit]);
      return null;
    },
  };
});

await import("../../i18n");
const { SetupDevice } = await import("./SetupDevice");
const { useSetup } = await import("../../stores/setup");
type Row = import("../../stores/setup").SetupRow;

const CMD = "curl -fsSL https://chatgpt.com/codex/install.sh | sh";
const acct = (id: string, client: Account["client"]): Account => ({
  id,
  client,
  name: id,
  color: "#6b8afd",
  configDir: null,
  icon: null,
  createdAt: 1,
});
const installable: ClientCheck = {
  installed: false,
  method: { kind: "script", command: CMD },
  node: "ok",
  commands: [CMD],
};
const noNode: ClientCheck = {
  installed: false,
  method: null,
  node: "missing",
  commands: ["npm install -g @google/gemini-cli"],
};
const ok: ClientCheck = { installed: true, method: null, node: "ok", commands: [] };

/** Like the store's: a re-check of a still-missing CLI puts its rows back to Install. */
const recheck = vi.fn(async (client: string) =>
  useSetup.setState({
    rows: useSetup
      .getState()
      .rows.map((r) => (r.account.client === client ? { ...r, state: "install" as const } : r)),
  }),
);
const close = vi.fn();

/** Opens the dialog with `rows`. */
function show(rows: Row[]) {
  useSetup.setState({ open: true, rows, recheck, close, load: async () => {} });
  render(<SetupDevice />);
}

beforeEach(() => {
  installs.length = 0;
  installError.next = null;
  recheck.mockClear();
  close.mockClear();
});

test("each row state renders its button", () => {
  show([
    { account: acct("Main", "codex"), check: installable, status: null, state: "install" },
    { account: acct("Gem", "gemini"), check: noNode, status: null, state: "steps" },
    { account: acct("Work", "claude"), check: ok, status: null, state: "signIn" },
  ]);
  expect(screen.getByRole("button", { name: "Install" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Show steps" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
});

test("install asks consent with the exact command, then runs it", async () => {
  show([{ account: acct("Main", "codex"), check: installable, status: null, state: "install" }]);
  fireEvent.click(screen.getByRole("button", { name: "Install" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent(CMD);
  fireEvent.click(screen.getByRole("button", { name: "Run and install" }));
  await vi.waitFor(() => expect(installs).toHaveLength(1));
  expect(installs[0][0]).toBe("codex");
});

test("exit 0 re-checks the CLI", async () => {
  show([{ account: acct("Main", "codex"), check: installable, status: null, state: "install" }]);
  fireEvent.click(screen.getByRole("button", { name: "Install" }));
  fireEvent.click(screen.getByRole("button", { name: "Run and install" }));
  await vi.waitFor(() => expect(installs).toHaveLength(1));
  term.exit(0);
  await vi.waitFor(() => expect(recheck).toHaveBeenCalledWith("codex"));
  expect(screen.queryByText(/didn't finish/)).toBeNull();
});

test("a failed install shows the error and brings Install back", async () => {
  show([{ account: acct("Main", "codex"), check: installable, status: null, state: "install" }]);
  fireEvent.click(screen.getByRole("button", { name: "Install" }));
  fireEvent.click(screen.getByRole("button", { name: "Run and install" }));
  await vi.waitFor(() => expect(installs).toHaveLength(1));
  term.exit(1);
  await vi.waitFor(() => expect(screen.getByText(/didn't finish/)).toBeInTheDocument());
  expect(screen.getByRole("button", { name: "Install" })).toBeInTheDocument();
});

test("an install that cannot start shows the error and brings Install back", async () => {
  installError.next = { code: "pty.spawn" };
  show([{ account: acct("Main", "codex"), check: installable, status: null, state: "install" }]);
  fireEvent.click(screen.getByRole("button", { name: "Install" }));
  fireEvent.click(screen.getByRole("button", { name: "Run and install" }));
  await vi.waitFor(() => expect(screen.getByText(/didn't finish/)).toBeInTheDocument());
  expect(screen.getByRole("button", { name: "Install" })).toBeInTheDocument();
  expect(recheck).toHaveBeenCalledWith("codex");
});

test("steps start with Node when it is missing", () => {
  show([{ account: acct("Gem", "gemini"), check: noNode, status: null, state: "steps" }]);
  fireEvent.click(screen.getByRole("button", { name: "Show steps" }));
  // Only the numbered steps, not the account row around them.
  const steps = screen.getAllByRole("listitem").filter((li) => li.parentElement?.tagName === "OL");
  expect(steps[0]).toHaveTextContent("Node.js 20");
  expect(steps[1]).toHaveTextContent("npm install -g @google/gemini-cli");
  expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
});

test("Later with the box ticked turns auto-open off", () => {
  show([{ account: acct("Gem", "gemini"), check: noNode, status: null, state: "steps" }]);
  fireEvent.click(screen.getByRole("checkbox", { name: "Don't show again" }));
  fireEvent.click(screen.getByRole("button", { name: "Later" }));
  expect(close).toHaveBeenCalledWith(true);
});
