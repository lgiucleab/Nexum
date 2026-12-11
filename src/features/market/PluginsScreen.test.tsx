/** Tests for the plugins screen: banners, cards and the result count line. */
import { act, fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import "../../i18n";
import { TooltipProvider } from "../../components/ui/tooltip";
import type { Account, ItemsPage, MarketItem } from "../../lib/api";
import { initialState, useApp } from "../../stores/app";
import { initialMarket, useMarket } from "../../stores/market";
import { PluginsScreen } from "./PluginsScreen";

/** Renders inside the tooltip provider, as the app does. */
const render = (ui: React.ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);

const account: Account = {
  id: "a1",
  client: "claude",
  name: "Work",
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
};
/** An item with overrides. */
const item = (id: string, extra: Partial<MarketItem> = {}): MarketItem => ({
  id,
  name: id,
  description: "",
  kinds: { plugin: true, skill: false, connector: false },
  source: "market",
  version: null,
  author: null,
  hooks: false,
  setup: false,
  popularity: null,
  updated: null,
  url: null,
  installed: false,
  enabled: null,
  verbs: ["install"],
  ...extra,
});
/** Shows `page` with the store's loaders stubbed. */
function show(page: Partial<ItemsPage>, accounts: Account[] = [account]) {
  useApp.setState({ ...initialState, ready: "ok", accounts, screen: "plugins" });
  useMarket.setState({
    ...initialMarket,
    accountByClient: accounts.length ? { claude: "a1" } : {},
    page: { items: [], total: 0, catalog: null, cliMissing: false, ...page },
    load: async () => {},
    loadMarketplaces: async () => {},
  });
  render(<PluginsScreen />);
}

beforeEach(() => useMarket.setState(initialMarket));

test("cards render description as text", () => {
  const evil = "<img src=x onerror=alert(1)>";
  show({ items: [item("p1", { description: evil })], total: 1 });
  expect(screen.getByText(evil)).toBeInTheDocument();
  expect(document.querySelector("img[src=x]")).toBeNull();
});

test("hooks flag shown only for items with hooks", () => {
  show({ items: [item("p1", { hooks: true }), item("p2")], total: 2 });
  expect(screen.getAllByTestId("hooks-flag")).toHaveLength(1);
});

test("no accounts shows the add-account banner", () => {
  show({}, []);
  fireEvent.click(screen.getByRole("button", { name: "Add a Claude account" }));
  expect(screen.getByRole("radio", { name: "Claude" })).toHaveAttribute("aria-checked", "true");
});

test("cli missing shows the banner", () => {
  show({ cliMissing: true });
  expect(screen.getByText(/Claude CLI not found/)).toBeInTheDocument();
});

test("showing N of total line", () => {
  show({ items: [item("p1"), item("p2")], total: 900 });
  expect(screen.getByText("Showing 2 of 900, refine your search")).toBeInTheDocument();
});

test("stale catalog shows the error text", () => {
  show({
    catalog: { source: "geminicli.com", fetchedAt: null, stale: true, error: "connection refused" },
  });
  expect(screen.getByText(/connection refused/)).toBeInTheDocument();
});

test("while the first page loads, the grid says so", () => {
  show({});
  act(() => useMarket.setState({ page: null, busy: true }));
  expect(screen.getByText("Loading…")).toBeInTheDocument();
});
