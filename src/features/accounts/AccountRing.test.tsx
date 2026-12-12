/** Tests for an account's ring in the rail. */
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Account } from "../../lib/api";
import { AccountRing } from "./AccountRing";

const account: Account = {
  id: "a1",
  client: "claude",
  name: "Work",
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
};

test("account ring fill follows five-hour usage", () => {
  render(
    <AccountRing account={account} status={{ signedIn: true, method: null }} fiveHourPct={31} />,
  );
  expect(screen.getByRole("button").getAttribute("style")).toContain("31%");
});

test("account ring shows the caution dot when signed out", () => {
  render(
    <AccountRing account={account} status={{ signedIn: false, method: null }} fiveHourPct={null} />,
  );
  expect(screen.getByTestId("status-dot")).toHaveClass("bg-caution");
});

test("account ring shows a green dot when signed in and a faint one when unknown", () => {
  const { rerender } = render(
    <AccountRing account={account} status={{ signedIn: true, method: null }} fiveHourPct={0} />,
  );
  expect(screen.getByTestId("status-dot")).toHaveClass("bg-green");
  rerender(<AccountRing account={account} status="unknown" fiveHourPct={0} />);
  expect(screen.getByTestId("status-dot")).toHaveClass("bg-faint");
});

test("account ring shows the account's icon instead of its initial", () => {
  render(<AccountRing account={{ ...account, icon: "★" }} status="unknown" fiveHourPct={0} />);
  expect(screen.getByTestId("account-mark")).toHaveTextContent("★");
  expect(screen.getByTestId("account-mark")).not.toHaveTextContent("W");
});
