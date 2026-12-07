/**
 * New-device setup: for every account, is its CLI installed here and is it
 * signed in? Drives the "Set up this device" dialog. It opens on its own
 * after a join or recovery (once the merge is done) and on start, unless the
 * user ticked "Don't show again"; Settings can always open it.
 */
import { create } from "zustand";
import * as api from "../lib/api";
import type { Account, AccountStatus, ClientCheck, ClientKind } from "../lib/api";
import { useApp } from "./app";

/** What a row offers next. */
export type RowState = "install" | "steps" | "installing" | "signIn" | "signedIn";
/** One account in the dialog; `status` null = its CLI cannot tell (Gemini, OpenCode). */
export type SetupRow = {
  account: Account;
  check: ClientCheck;
  status: AccountStatus | null;
  state: RowState;
};

/** Set when the user ticks "Don't show again". */
const OFF_KEY = "nexum.setupDevice.off";

/** The row's next step from its CLI check and sign-in status. */
export function rowState(check: ClientCheck, status: AccountStatus | null): RowState {
  if (!check.installed) return check.method ? "install" : "steps";
  return status?.signedIn === true ? "signedIn" : "signIn";
}

/** True when something needs the user: a missing CLI or a known signed-out account. */
export function needsSetup(rows: SetupRow[]): boolean {
  return rows.some(
    (r) =>
      r.state === "install" || r.state === "steps" || (r.state === "signIn" && r.status !== null),
  );
}

/** The setup store's data and actions. */
export type SetupStore = {
  open: boolean;
  rows: SetupRow[];
  /** Checks each distinct CLI once, and asks sign-in status only where the CLI is installed. */
  load(): Promise<void>;
  /** Loads, then opens if something needs the user and "Don't show again" is off. */
  autoOpen(): Promise<void>;
  /** Opens the dialog (from Settings), ignoring "Don't show again". */
  show(): void;
  close(dontShowAgain: boolean): void;
  /** Marks a sign-in as done; closes the dialog when every row is signed in. */
  markSignedIn(accountId: string): void;
  /** Re-checks one CLI (after an install ends) and updates its rows. */
  recheck(client: ClientKind): Promise<void>;
  /**
   * Before a sign-in: true if `client`'s CLI is installed here. If not, opens
   * this dialog (where it can be installed) and returns false.
   */
  readyToSignIn(client: ClientKind): Promise<boolean>;
  /** Sets a CLI's rows to `installing` while its install terminal runs. */
  setInstalling(client: ClientKind): void;
};

/** Status for an account whose CLI is installed; failures count as unknown. */
const statusOf = (check: ClientCheck, id: string) =>
  check.installed ? api.accountsStatus(id).catch(() => null) : Promise.resolve(null);

/** Builds the rows for `accounts` from one check per CLI. */
async function rowsFor(accounts: Account[], checks: Map<ClientKind, ClientCheck>) {
  return Promise.all(
    accounts.map(async (account) => {
      const check = checks.get(account.client)!;
      const status = await statusOf(check, account.id);
      return { account, check, status, state: rowState(check, status) };
    }),
  );
}

export const useSetup = create<SetupStore>()((set, get) => ({
  open: false,
  rows: [],

  async load() {
    const accounts = useApp.getState().accounts;
    const clients = [...new Set(accounts.map((a) => a.client))];
    const checks = new Map(
      await Promise.all(clients.map(async (c) => [c, await api.clientsCheck(c)] as const)),
    );
    set({ rows: await rowsFor(accounts, checks) });
  },

  async autoOpen() {
    if (localStorage.getItem(OFF_KEY) === "1") return;
    await get().load();
    if (needsSetup(get().rows)) set({ open: true });
  },

  show() {
    set({ open: true });
    void get().load();
  },

  close(dontShowAgain) {
    if (dontShowAgain) localStorage.setItem(OFF_KEY, "1");
    set({ open: false });
  },

  markSignedIn(accountId) {
    const rows = get().rows.map((r) =>
      r.account.id === accountId ? { ...r, state: "signedIn" as const } : r,
    );
    set({ rows, open: get().open && !rows.every((r) => r.state === "signedIn") });
  },

  async recheck(client) {
    const check = await api.clientsCheck(client);
    const mine = get().rows.filter((r) => r.account.client === client);
    const fresh = await rowsFor(
      mine.map((r) => r.account),
      new Map([[client, check]]),
    );
    const byId = new Map(fresh.map((r) => [r.account.id, r]));
    set({ rows: get().rows.map((r) => byId.get(r.account.id) ?? r) });
  },

  async readyToSignIn(client) {
    if ((await api.clientsCheck(client)).installed) return true;
    get().show();
    return false;
  },

  setInstalling(client) {
    set({
      rows: get().rows.map((r) =>
        r.account.client === client ? { ...r, state: "installing" as const } : r,
      ),
    });
  },
}));
