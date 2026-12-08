/** Tests for the marketplaces list: adding, updating and removing sources. */
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

const runs: unknown[][] = [];
vi.mock("../../lib/api", () => ({
  marketRun: async (...args: unknown[]) => {
    runs.push(args);
    return [];
  },
  marketItems: async () => ({ items: [], total: 0, catalog: null, cliMissing: false }),
  marketMarketplaces: async () => [
    { name: "official", source: "github.com/example/plugins", updated: null },
  ],
}));

await import("../../i18n");
const { initialState, useApp } = await import("../../stores/app");
const { initialMarket, useMarket } = await import("../../stores/market");
const { MarketplacesView } = await import("./MarketplacesView");

test("marketplace add sends the source", async () => {
  useApp.setState({
    ...initialState,
    accounts: [
      {
        id: "c1",
        client: "claude",
        name: "Work",
        color: "#d97757",
        configDir: null,
        icon: null,
        createdAt: 1,
      },
    ],
  });
  useMarket.setState({
    ...initialMarket,
    accountByClient: { claude: "c1" },
    marketplaces: [{ name: "official", source: "github.com/example/plugins", updated: null }],
  });
  render(<MarketplacesView />);
  fireEvent.change(screen.getByRole("textbox", { name: "Marketplace source" }), {
    target: { value: "owner/repo" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add marketplace" }));
  await vi.waitFor(() => expect(runs).toHaveLength(1));
  expect(runs[0]).toEqual([["c1"], { kind: "marketplaceAdd", source: "owner/repo" }]);
  await vi.waitFor(() =>
    expect(screen.getByRole("button", { name: "Remove official" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove official" }));
  await vi.waitFor(() => expect(runs).toHaveLength(2));
  expect(runs[1][1]).toEqual({ kind: "marketplaceRemove", name: "official" });
});
