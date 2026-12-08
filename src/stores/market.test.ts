/** Tests for the market store, with the backend API and the app store mocked. */
import { beforeEach, expect, test, vi } from "vitest";
import type { Account, ItemsPage } from "../lib/api";

/** Every API call made, by wrapper name. */
const calls: Record<string, unknown[][]> = {};
/** What each mocked wrapper does. */
let impl: Record<string, (...args: unknown[]) => unknown> = {};
const NAMES = ["marketItems", "marketDetails", "marketMarketplaces", "marketRun"];
/** Errors the store sent to the app store's error bar. */
const appErrors: unknown[] = [];
vi.mock("../lib/api", () =>
  Object.fromEntries(
    NAMES.map((name) => [
      name,
      async (...args: unknown[]) => {
        (calls[name] ??= []).push(args);
        return impl[name]?.(...args);
      },
    ]),
  ),
);

/** The accounts the mocked app store holds. */
let accounts: Account[] = [];
vi.mock("./app", () => ({
  useApp: {
    getState: () => ({ accounts }),
    setState: (s: { error: unknown }) => void appErrors.push(s.error),
  },
}));

const { useMarket, initialMarket, targetAccounts } = await import("./market");

/** An account of `client` with id `id`. */
const acct = (id: string, client: Account["client"]): Account => ({
  id,
  client,
  name: id,
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
});
/** An empty items page whose total tags which request it answers. */
const page = (total: number): ItemsPage => ({ items: [], total, catalog: null, cliMissing: false });

beforeEach(() => {
  appErrors.length = 0;
  for (const k of Object.keys(calls)) delete calls[k];
  impl = {};
  accounts = [acct("c1", "claude"), acct("c2", "claude"), acct("x1", "codex")];
  useMarket.setState(initialMarket);
});

test("setClient picks that provider's first account", () => {
  useMarket.getState().setClient("codex");
  const s = useMarket.getState();
  expect(s.client).toBe("codex");
  expect(s.accountByClient.codex).toBe("x1");
});

test("run with allAccounts targets every account of the provider only", async () => {
  impl.marketRun = () => [];
  impl.marketItems = () => page(0);
  useMarket.getState().setClient("claude");
  useMarket.getState().setAllAccounts(true);
  expect(targetAccounts(useMarket.getState(), accounts).map((a) => a.id)).toEqual(["c1", "c2"]);
  await useMarket.getState().run({ kind: "uninstall", id: "p@m" });
  expect(calls.marketRun[0][0]).toEqual(["c1", "c2"]);
});

test("a slow load does not overwrite a newer search", async () => {
  let release: (p: ItemsPage) => void = () => {};
  impl.marketItems = (_a, _v, _s, search) =>
    search === "slow" ? new Promise<ItemsPage>((r) => (release = r)) : page(2);
  useMarket.getState().setClient("claude");
  useMarket.setState({ search: "slow" });
  const slow = useMarket.getState().load();
  useMarket.setState({ search: "fast" });
  await useMarket.getState().load();
  release(page(1));
  await slow;
  expect(useMarket.getState().page?.total).toBe(2);
});

test("run reloads the page and keeps results", async () => {
  const result = { accountId: "c1", ok: true, message: "done", shownCommand: null };
  impl.marketRun = () => [result];
  impl.marketItems = () => page(5);
  useMarket.getState().setClient("claude");
  const out = await useMarket.getState().run({ kind: "install", id: "p@m", accept: null });
  expect(out).toEqual([result]);
  expect(calls.marketRun[0][0]).toEqual(["c1"]);
  expect(calls.marketItems.length).toBe(1);
  expect(useMarket.getState().results).toEqual([result]);
  expect(useMarket.getState().page?.total).toBe(5);
});

test("select quietly closes the panel when the item is gone", async () => {
  impl.marketDetails = () => Promise.reject({ code: "market.invalid_id", message: "x" });
  useMarket.getState().setClient("gemini");
  useMarket.setState({
    accountByClient: { gemini: "x1" },
    selected: { item: {} as never, installFlow: "terminal" },
  });
  await useMarket.getState().select("cloud-run", true);
  expect(useMarket.getState().selected).toBeNull();
  expect(appErrors).toEqual([]);
});

test("setAccount clears the selected item and results", () => {
  useMarket.setState({
    selected: { item: {} as never, installFlow: "direct" },
    results: [{ accountId: "c1", ok: true, message: "", shownCommand: null }],
  });
  useMarket.getState().setAccount("c2");
  expect(useMarket.getState().selected).toBeNull();
  expect(useMarket.getState().results).toBeNull();
});
