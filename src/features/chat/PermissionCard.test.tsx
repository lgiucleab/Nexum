/** Tests for the permission card. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import en from "../../i18n/en.json";
import { PermissionCard } from "./PermissionCard";
import type { Item } from "./transcript";

/** A permission item in `state`. */
const item = (
  state: Extract<Item, { kind: "permission" }>["state"],
): Extract<Item, { kind: "permission" }> => ({
  kind: "permission",
  key: "0",
  id: "req-1",
  tool: "Bash",
  input: { command: "cargo test" },
  state,
  automatic: false,
  at: 0,
});

test("permission card buttons answer with the right decision", async () => {
  const onAnswer = vi.fn();
  render(<PermissionCard item={item("open")} client="claude" onAnswer={onAnswer} />);
  expect(screen.getByText("cargo test")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: en.chat.permission.always }));
  await userEvent.click(screen.getByRole("button", { name: en.chat.permission.allow }));
  await userEvent.click(screen.getByRole("button", { name: en.chat.permission.deny }));
  expect(onAnswer.mock.calls).toEqual([
    ["req-1", "always_allow"],
    ["req-1", "allow"],
    ["req-1", "deny"],
  ]);
});

test("expired permission shows no buttons", () => {
  render(<PermissionCard item={item("expired")} client="claude" onAnswer={() => {}} />);
  expect(screen.queryAllByRole("button")).toEqual([]);
  expect(screen.getByText(en.chat.permission.expired)).toBeInTheDocument();
});
