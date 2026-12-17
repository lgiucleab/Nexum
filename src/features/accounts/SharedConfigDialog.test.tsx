/** Tests for "Share config": the comparison table, the hook warning and the copy. */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import type { Account, SharedStatus } from "../../lib/api";

const calls: Record<string, unknown[][]> = {};
let status: SharedStatus;
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<object>()),
  sharedConfigStatus: async (...args: unknown[]) => {
    (calls.status ??= []).push(args);
    return status;
  },
  sharedConfigCopy: async (...args: unknown[]) => {
    (calls.copy ??= []).push(args);
    return { backedUp: 2 };
  },
}));
const { useApp } = await import("../../stores/app");
const { SharedConfigDialog } = await import("./SharedConfigDialog");

const acc = (id: string, name: string, configDir: string | null): Account => ({
  id,
  client: "claude",
  name,
  color: "#d97757",
  configDir,
  icon: null,
  createdAt: 1,
});

beforeEach(() => {
  for (const k of Object.keys(calls)) delete calls[k];
  status = {
    items: [
      { name: "CLAUDE.md", count: 1 },
      { name: "settings.json", count: 1 },
      { name: "skills", count: 6 },
      { name: "agents", count: null },
      { name: "commands", count: null },
      { name: "output-styles", count: null },
    ],
    targets: [
      { accountId: "a2", states: ["differs", "missing", "same", null, null, null] },
      { accountId: "a3", states: ["same", "same", "same", null, null, null] },
    ],
    hooks: [{ event: "Stop", command: "~/.claude/hooks/notify.sh" }],
  };
  useApp.setState({
    accounts: [
      acc("a2", "Personal", "/d/a2"),
      acc("a1", "Work", null),
      acc("a3", "Client", "/d/a3"),
    ],
  });
});

test("starts on the default login and shows how each account compares", async () => {
  render(<SharedConfigDialog onClose={() => {}} />);
  expect(await screen.findByText("differs")).toBeInTheDocument();
  expect(calls.status).toEqual([["a1"]]);
  const row = screen.getByText("CLAUDE.md").closest("tr")!;
  expect(within(row).getByText("differs")).toBeInTheDocument();
  expect(within(row).getByText("same")).toBeInTheDocument();
  expect(screen.getByText("~/.claude/hooks/notify.sh")).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "agents" })).toBeDisabled();
});

test("copies the ticked items to the ticked accounts and reports the backups", async () => {
  render(<SharedConfigDialog onClose={() => {}} />);
  await screen.findByText("differs");
  fireEvent.click(screen.getByRole("switch", { name: "Client" }));
  fireEvent.click(screen.getByRole("switch", { name: "skills" }));
  fireEvent.click(screen.getByRole("button", { name: "Copy to 1 account" }));
  expect(await screen.findByText(/2 replaced items were backed up/)).toBeInTheDocument();
  expect(calls.copy).toEqual([["a1", ["a2"], ["CLAUDE.md", "settings.json"]]]);
  // The table is read again after the copy (that read may land after the message).
  await waitFor(() => expect(calls.status).toHaveLength(2));
});

test("can't copy when every ticked account already has the same files", async () => {
  render(<SharedConfigDialog onClose={() => {}} />);
  await screen.findByText("differs");
  fireEvent.click(screen.getByRole("switch", { name: "Personal" }));
  expect(screen.getByRole("button", { name: "Copy to 1 account" })).toBeDisabled();
});

test("switching the source clears the old table until the new one arrives", async () => {
  render(<SharedConfigDialog onClose={() => {}} />);
  await screen.findByText("differs");
  let release: (s: SharedStatus) => void = () => {};
  const pending = new Promise<SharedStatus>((r) => (release = r));
  const api = await import("../../lib/api");
  vi.spyOn(api, "sharedConfigStatus").mockReturnValueOnce(pending);
  // The source picker is the only button that opens a list box.
  const picker = screen
    .getAllByRole("button")
    .find((b) => b.getAttribute("aria-haspopup") === "listbox");
  await userEvent.click(picker!);
  await userEvent.click(await screen.findByRole("option", { name: "Personal" }));
  expect(screen.queryByText("differs")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Copy to/ })).toBeDisabled();
  release(status);
  expect(await screen.findByText("differs")).toBeInTheDocument();
});
