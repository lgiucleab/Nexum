/** Tests for the Upgrade window and the Pro store, with the plan commands mocked. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import type { Plan } from "../../lib/api";
import { initialPro, usePro } from "../../stores/pro";
import { initialSync, useSync } from "../../stores/sync";
import { UpgradeDialog } from "./UpgradeDialog";

const api = vi.hoisted(() => ({
  plan: null as Plan | null,
  checkout: vi.fn(async (plan: string) => void plan),
  portal: vi.fn(async () => {}),
  resume: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
}));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  syncPlan: async () => api.plan,
  syncCheckout: (p: string) => api.checkout(p),
  syncBillingPortal: () => api.portal(),
  syncResume: () => api.resume(),
  syncCheckoutClose: () => api.close(),
}));

const none: Plan = {
  pro: false,
  status: null,
  plan: null,
  renewsAt: null,
  endsAt: null,
  trialEndsAt: null,
};

beforeEach(() => {
  api.plan = none;
  vi.clearAllMocks();
  usePro.setState(initialPro);
  useSync.setState({
    ...initialSync,
    status: {
      configured: true,
      signedIn: true,
      email: "user@example.com",
      enabled: true,
      deviceReady: true,
      accountHasData: null,
      syncUrl: null,
    },
  });
});
afterEach(() => {
  usePro.getState().stopWaiting();
  vi.useRealTimers();
});

test("a first-time buyer is offered the trial for the chosen period", async () => {
  render(<UpgradeDialog />);
  act(() => usePro.getState().show());
  const trial = await screen.findByRole("button", { name: "Start 14-day free trial" });
  fireEvent.click(screen.getByRole("button", { name: "Monthly" }));
  fireEvent.click(trial);
  await vi.waitFor(() => expect(api.checkout).toHaveBeenCalledWith("monthly"));
  expect(await screen.findByText("Finish in the checkout window")).toBeInTheDocument();
});

test("someone who subscribed before gets Subscribe, not a second trial", async () => {
  api.plan = { ...none, status: "canceled" };
  render(<UpgradeDialog />);
  act(() => usePro.getState().show());
  expect(await screen.findByRole("button", { name: "Subscribe" })).toBeInTheDocument();
  expect(screen.queryByText("Start 14-day free trial")).toBeNull();
});

test("the wait ends when the plan turns Pro, and sync starts again", async () => {
  vi.useFakeTimers();
  useSync.setState({ paused: true });
  await usePro.getState().buy("yearly");
  expect(usePro.getState().waiting).toBe(true);
  api.plan = { ...none, pro: true, status: "trialing", trialEndsAt: "2027-01-01T00:00:00Z" };
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4000);
  });
  expect(usePro.getState()).toMatchObject({ waiting: false, welcomed: true });
  expect(useSync.getState().paused).toBe(false);
  expect(api.resume).toHaveBeenCalled();
  expect(api.close).toHaveBeenCalled();
});

test("a Pro account sees its plan and Manage subscription", async () => {
  api.plan = { ...none, pro: true, status: "active", endsAt: "2027-03-01T12:00:00Z" };
  render(<UpgradeDialog />);
  act(() => usePro.getState().show());
  fireEvent.click(await screen.findByRole("button", { name: "Manage subscription" }));
  expect(screen.getByText(/Cancelled · Pro until/)).toBeInTheDocument();
  await vi.waitFor(() => expect(api.portal).toHaveBeenCalled());
});
