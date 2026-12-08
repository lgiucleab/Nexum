/** Tests for the new-device setup store and its trigger in the sync store, with the API mocked. */
import { beforeEach, expect, test, vi } from "vitest";
import type { Account, AccountStatus, ClientCheck, ClientKind } from "../lib/api";

/** Every API call made, by wrapper name. */
const calls: Record<string, unknown[][]> = {};
let checks: Partial<Record<ClientKind, ClientCheck>> = {};
let statuses: Record<string, AccountStatus | null> = {};

vi.mock("../lib/api", () => {
  const rec =
    (name: string, f: (...a: unknown[]) => unknown = () => undefined) =>
    async (...args: unknown[]) => {
      (calls[name] ??= []).push(args);
      return f(...args);
    };
  return {
    clientsCheck: rec("clientsCheck", (c) => checks[c as ClientKind]),
    accountsStatus: rec("accountsStatus", (id) => statuses[id as string]),
    syncMergeCandidates: rec("syncMergeCandidates", () => []),
    syncMerge: rec("syncMerge"),
    syncStatus: rec("syncStatus", () => ({ enabled: true, deviceReady: true })),
    syncDevices: rec("syncDevices", () => []),
  };
});
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const { rowState, needsSetup, useSetup } = await import("./setup");
const { useSync } = await import("./sync");
const { useApp } = await import("./app");

const OFF = "nexum.setupDevice.off";
const installed: ClientCheck = { installed: true, method: null, node: "ok", commands: [] };
const missing: ClientCheck = {
  installed: false,
  method: { kind: "script", command: "curl -fsSL https://claude.ai/install.sh | bash" },
  node: "missing",
  commands: [],
};

/** An account on `client`. */
const acct = (id: string, client: ClientKind): Account => ({
  id,
  client,
  name: id,
  color: "#000",
  configDir: null,
  icon: null,
  createdAt: 0,
});

beforeEach(() => {
  for (const k of Object.keys(calls)) delete calls[k];
  checks = {};
  statuses = {};
  localStorage.clear();
  useSetup.setState({ open: false, rows: [] });
  useSync.setState({ mergeDue: false, setupDue: false });
});

test("rowState truth table", () => {
  expect(rowState(missing, null)).toBe("install");
  expect(rowState({ ...missing, method: null }, null)).toBe("steps");
  expect(rowState(installed, { signedIn: true, method: null })).toBe("signedIn");
  expect(rowState(installed, { signedIn: false, method: null })).toBe("signIn");
  expect(rowState(installed, null)).toBe("signIn");
});

test("two accounts on the same CLI are checked once", async () => {
  useApp.setState({ accounts: [acct("a", "claude"), acct("b", "claude")] });
  checks = { claude: installed };
  statuses = { a: { signedIn: true, method: null }, b: { signedIn: false, method: null } };
  await useSetup.getState().load();
  expect(calls.clientsCheck).toHaveLength(1);
  expect(useSetup.getState().rows.map((r) => r.state)).toEqual(["signedIn", "signIn"]);
});

test("a missing CLI skips the status call", async () => {
  useApp.setState({ accounts: [acct("a", "codex")] });
  checks = { codex: missing };
  await useSetup.getState().load();
  expect(calls.accountsStatus).toBeUndefined();
  expect(needsSetup(useSetup.getState().rows)).toBe(true);
});

test("unknown status alone does not trigger", async () => {
  useApp.setState({ accounts: [acct("g", "gemini")] });
  checks = { gemini: installed };
  statuses = { g: null };
  await useSetup.getState().load();
  expect(needsSetup(useSetup.getState().rows)).toBe(false);
});

test("don't show again skips auto open, but show still opens", async () => {
  useApp.setState({ accounts: [acct("a", "codex")] });
  checks = { codex: missing };
  useSetup.getState().close(true);
  expect(localStorage.getItem(OFF)).toBe("1");
  await useSetup.getState().autoOpen();
  expect(useSetup.getState().open).toBe(false);
  useSetup.getState().show();
  expect(useSetup.getState().open).toBe(true);
});

test("opens after the merge, not before", async () => {
  useApp.setState({ accounts: [acct("a", "codex")] });
  checks = { codex: missing };
  useSync.setState({ mergeDue: true, setupDue: true });
  await useSync.getState().synced();
  expect(calls.syncMergeCandidates).toHaveLength(1);
  expect(useSetup.getState().open).toBe(false);
  await useSync.getState().synced();
  expect(useSetup.getState().open).toBe(true);
  expect(useSync.getState().setupDue).toBe(false);
});

test("closes when every account is signed in", async () => {
  useApp.setState({ accounts: [acct("a", "claude"), acct("g", "gemini")] });
  checks = { claude: installed, gemini: installed };
  statuses = { a: { signedIn: false, method: null }, g: null };
  await useSetup.getState().load();
  useSetup.getState().show();
  useSetup.getState().markSignedIn("a");
  expect(useSetup.getState().open).toBe(true);
  useSetup.getState().markSignedIn("g");
  expect(useSetup.getState().open).toBe(false);
});

test("signing in with a missing CLI opens setup instead", async () => {
  useApp.setState({ accounts: [acct("a", "codex")] });
  checks = { codex: missing };
  expect(await useSetup.getState().readyToSignIn("codex")).toBe(false);
  expect(useSetup.getState().open).toBe(true);
});

test("signing in with an installed CLI goes ahead", async () => {
  checks = { claude: installed };
  expect(await useSetup.getState().readyToSignIn("claude")).toBe(true);
  expect(useSetup.getState().open).toBe(false);
});
