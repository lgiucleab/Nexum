/** Tests for the Limits screen: account rows, forecasts, € totals, the period switch and the rate. */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Account, AccountUsage, UsageSnapshot } from "../../lib/api";

const H = 3_600_000;
const NOW = Date.now();

/** Every `since` usageHistory was called with, and what it answers. */
const calls: number[] = [];
let answer: AccountUsage[] = [];
vi.mock("../../lib/api", () => ({
  usageHistory: async (since: number) => {
    calls.push(since);
    return answer;
  },
}));

await import("../../i18n");
const { useApp } = await import("../../stores/app");
const { LimitsScreen } = await import("./LimitsScreen");

const acct = (id: string, client: Account["client"]): Account => ({
  id,
  client,
  name: id,
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
});
/** A five-hour reading `ago` ms before now. */
const snap = (ago: number, pct: number, resetIn: number): UsageSnapshot => ({
  ts: NOW - ago,
  status: null,
  costUsd: null,
  usage: {
    five_hour_pct: pct,
    five_hour_resets_at: new Date(NOW + resetIn).toISOString(),
    seven_day_pct: 41,
    seven_day_resets_at: new Date(NOW + 72 * H).toISOString(),
  },
});

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  answer = [
    // 20% an hour, at 60% now, resets in 3 h: runs out in about 2 h.
    { accountId: "Main", snapshots: [snap(2 * H, 20, 3 * H), snap(0, 60, 3 * H)], costUsd: 100 },
    { accountId: "Work", snapshots: [], costUsd: 50 },
    { accountId: "Cx", snapshots: [], costUsd: 0 },
  ];
  useApp.setState({
    accounts: [acct("Main", "claude"), acct("Work", "claude"), acct("Cx", "codex")],
  });
});

test("a Claude row shows its bars and forecast", async () => {
  render(<LimitsScreen />);
  expect(await screen.findByText(/60%/)).toBeInTheDocument();
  expect(screen.getByText(/runs out in ~1h 5\dm|runs out in ~2h 0m/)).toBeInTheDocument();
  expect(screen.getByText(/41%/)).toBeInTheDocument();
});

test("an account with no readings and a CLI that reports none say so", async () => {
  render(<LimitsScreen />);
  expect(await screen.findByText(/No readings yet/)).toBeInTheDocument();
  expect(screen.getByText(/doesn't report its limits/)).toBeInTheDocument();
});

test("a reading without percents still counts as no readings", async () => {
  const empty = {
    ...snap(0, 0, H),
    usage: { ...snap(0, 0, H).usage, five_hour_pct: null, seven_day_pct: null },
  };
  answer = [{ accountId: "Main", snapshots: [empty], costUsd: 0 }];
  useApp.setState({ accounts: [acct("Main", "claude")] });
  render(<LimitsScreen />);
  expect(await screen.findByText(/No readings yet/)).toBeInTheDocument();
});

test("the cost total is in euros at the default rate", async () => {
  render(<LimitsScreen />);
  expect(await screen.findByText("€138.00")).toBeInTheDocument();
});

test("changing the rate updates totals and is remembered", async () => {
  render(<LimitsScreen />);
  await screen.findByText("€138.00");
  fireEvent.change(screen.getByRole("textbox", { name: /€ per \$/ }), { target: { value: "1" } });
  expect(await screen.findByText("€150.00")).toBeInTheDocument();
  expect(localStorage.getItem("nexum.eurPerUsd")).toBe("1");
});

test("a bad rate shows no euro amounts", async () => {
  render(<LimitsScreen />);
  await screen.findByText("€138.00");
  fireEvent.change(screen.getByRole("textbox", { name: /€ per \$/ }), { target: { value: "x" } });
  expect(screen.queryByText(/NaN/)).toBeNull();
  expect(screen.queryByText("€138.00")).toBeNull();
});

test("the period switch asks for costs since the new start", async () => {
  render(<LimitsScreen />);
  await screen.findByText("€138.00");
  fireEvent.click(screen.getByRole("radio", { name: "30 days" }));
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  expect(Math.abs(calls[1] - (Date.now() - 30 * 24 * H))).toBeLessThan(5_000);
});

test("an OpenCode row shows its cost; a Codex row shows none", async () => {
  answer = [
    { accountId: "Oc", snapshots: [], costUsd: 10 },
    { accountId: "Cx", snapshots: [], costUsd: 0 },
  ];
  useApp.setState({ accounts: [acct("Oc", "open_code"), acct("Cx", "codex")] });
  render(<LimitsScreen />);
  const rows = await screen.findAllByRole("listitem");
  const row = (name: string) => rows.find((r) => within(r).queryByText(name))!;
  expect(within(row("Oc")).getByText("€9.20")).toBeInTheDocument();
  expect(within(row("Cx")).queryByText(/€/)).toBeNull();
});
