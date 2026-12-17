/** Tests for the sync screens, with the sync store's actions stubbed. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import type { MergePair, SyncStatus } from "../../lib/api";
import { initialSync, useSync } from "../../stores/sync";
import { ApproveDevice } from "./ApproveDevice";
import { Devices } from "./Devices";
import { MergeScreen } from "./MergeScreen";
import { SetupRecovery } from "./SetupRecovery";
import { SyncSettings } from "./SyncSettings";

const synced: SyncStatus = {
  configured: true,
  signedIn: true,
  email: "user@example.com",
  enabled: true,
  deviceReady: true,
  accountHasData: null,
  syncUrl: "https://sync.example.dev",
};

beforeEach(() => {
  useSync.setState({ ...initialSync, refresh: async () => {} });
});

test("recovery_key_needs_last_group_typed_back", async () => {
  const confirmSetup = vi.fn(async (g: string) => g === "GX4R");
  useSync.setState({ recoveryKey: "7QKD-M2XA-GX4R", confirmSetup });
  render(<SetupRecovery />);
  // The last group is a separate span (shown in amber), so check the whole text.
  expect(document.body.textContent).toContain("7QKD-M2XA-GX4R");
  expect(screen.getByText("GX4R")).toBeInTheDocument();
  const start = screen.getByRole("button", { name: /I saved it/ });
  expect(start).toBeDisabled();

  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "AAAA" } });
  fireEvent.click(start);
  await vi.waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());

  fireEvent.change(input, { target: { value: "gx4r" } });
  fireEvent.click(start);
  await vi.waitFor(() => expect(confirmSetup).toHaveBeenLastCalledWith("gx4r"));
});

test("approve_dialog_shows_code_and_warning", () => {
  const approve = vi.fn(async () => {});
  const reject = vi.fn(async () => {});
  useSync.setState({
    status: synced,
    pending: [{ id: "r1", code: "48102297", tampered: false }],
    approve,
    reject,
  });
  render(<ApproveDevice />);
  expect(screen.getByText("4810 · 2297")).toBeInTheDocument();
  expect(screen.getByText(/If the codes are different, don't approve/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Approve/ }));
  expect(approve).toHaveBeenCalledWith("r1");
});

test("approve dialog refuses a tampered request", () => {
  useSync.setState({
    status: synced,
    pending: [{ id: "r1", code: null, tampered: true }],
  });
  render(<ApproveDevice />);
  expect(screen.queryByRole("button", { name: /Approve/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Reject" })).toBeInTheDocument();
});

test("merge_screen_sends_only_ticked_pairs", async () => {
  const pairs: MergePair[] = [
    { kind: "project", local: "l1", remote: "r1", name: "nexum" },
    { kind: "account", local: "l2", remote: "r2", name: "Work" },
    { kind: "project", local: "l3", remote: "r3", name: "scratch" },
  ];
  const merge = vi.fn(async () => {});
  render(<MergeScreen pairs={pairs} onMerge={merge} />);
  const boxes = screen.getAllByRole("switch");
  expect(boxes).toHaveLength(3);
  fireEvent.click(boxes[2]); // untick "scratch"
  fireEvent.click(screen.getByRole("button", { name: "Merge 2" }));
  expect(merge).toHaveBeenCalledWith([pairs[0], pairs[1]]);
});

test("wipe_needs_confirmation", async () => {
  const wipe = vi.fn(async () => {});
  useSync.setState({ status: synced, devices: [{ id: "d1", thisDevice: true, name: null }], wipe });
  render(<SyncSettings />);
  fireEvent.click(screen.getByRole("button", { name: /Delete synced data/ }));
  const confirm = screen.getByRole("button", { name: "Delete synced data" });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "DELETE" } });
  fireEvent.click(confirm);
  expect(wipe).toHaveBeenCalled();
});

test("wiped_elsewhere_offers_sign_out_or_start_again", () => {
  const startAgain = vi.fn(async () => {});
  const signOut = vi.fn(async () => {});
  useSync.setState({ status: synced, stopped: "wiped", startAgain, signOut });
  render(<SyncSettings />);
  expect(screen.getByText(/deleted from another device/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Start again" }));
  expect(startAgain).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(signOut).toHaveBeenCalled();
});

test("a removed device can only sign out", () => {
  useSync.setState({ status: synced, stopped: "removed" });
  render(<SyncSettings />);
  expect(screen.getByText(/This device was removed from sync/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Start again" })).not.toBeInTheDocument();
});

test("Not now on first setup closes without setting up", () => {
  const setup = vi.fn(async () => {});
  const onClose = vi.fn();
  useSync.setState({
    status: { ...synced, deviceReady: false, accountHasData: false },
    setup,
  });
  render(<SyncSettings onClose={onClose} />);
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(onClose).toHaveBeenCalled();
  expect(setup).not.toHaveBeenCalled();
});

test("Not now on join closes without requesting", () => {
  const join = vi.fn(async () => {});
  const onClose = vi.fn();
  useSync.setState({
    status: { ...synced, deviceReady: false, accountHasData: true },
    join,
  });
  render(<SyncSettings onClose={onClose} />);
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(onClose).toHaveBeenCalled();
  expect(join).not.toHaveBeenCalled();
});

test("no Not now while the recovery key is shown, or without onClose", () => {
  useSync.setState({ status: { ...synced, deviceReady: false }, recoveryKey: "7QKD-M2XA-GX4R" });
  const { unmount } = render(<SyncSettings onClose={() => {}} />);
  expect(screen.queryByRole("button", { name: "Not now" })).not.toBeInTheDocument();
  unmount();
  useSync.setState({
    recoveryKey: null,
    status: { ...synced, deviceReady: false, accountHasData: false },
  });
  render(<SyncSettings />);
  expect(screen.queryByRole("button", { name: "Not now" })).not.toBeInTheDocument();
});

test("devices show their names and can be renamed", async () => {
  const renameDevice = vi.fn(async () => {});
  useSync.setState({
    status: synced,
    devices: [
      { id: "d1", thisDevice: true, name: "MacBook Pro" },
      { id: "d2-abcdef", thisDevice: false, name: null },
    ],
    renameDevice,
  });
  render(<Devices />);
  expect(screen.getByText("MacBook Pro")).toBeInTheDocument();
  expect(screen.getByText("This device")).toBeInTheDocument();
  // An unnamed device keeps its short id.
  expect(screen.getByText("Device abcdef")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Rename Device abcdef" }));
  const field = screen.getByRole("textbox", { name: "Device name" });
  fireEvent.change(field, { target: { value: "Office PC" } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(renameDevice).toHaveBeenCalledWith("d2-abcdef", "Office PC");
});
