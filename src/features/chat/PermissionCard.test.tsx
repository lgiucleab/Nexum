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
  input: { command: "bun run test" },
  state,
  automatic: false,
  at: 0,
});

test("open card shows paragraph, question and two buttons", async () => {
  const onAnswer = vi.fn();
  const { container } = render(
    <PermissionCard item={item("open")} client="claude" onAnswer={onAnswer} />,
  );
  expect(container).toHaveTextContent("Claude wants to run bun run test");
  expect(screen.getByText("bun run test").tagName).toBe("CODE");
  expect(screen.getByText("Allow Claude to run this command?")).toBeInTheDocument();
  // No keycaps drawn.
  expect(container.textContent).not.toMatch(/⌘|↵|Esc|Ctrl/);
  await userEvent.click(screen.getByRole("button", { name: en.chat.permission.allow }));
  await userEvent.click(screen.getByRole("button", { name: en.chat.permission.deny }));
  expect(onAnswer.mock.calls).toEqual([
    ["req-1", "allow"],
    ["req-1", "deny"],
  ]);
});

test("Allow menu offers always allow", async () => {
  const onAnswer = vi.fn();
  render(<PermissionCard item={item("open")} client="claude" onAnswer={onAnswer} />);
  await userEvent.click(screen.getByRole("button", { name: en.chat.permission.more }));
  await userEvent.click(screen.getByRole("menuitem", { name: en.chat.permission.always }));
  expect(onAnswer).toHaveBeenCalledWith("req-1", "always_allow");
});

test("answered card is one line", () => {
  const { container } = render(
    <PermissionCard item={item("allowed")} client="claude" onAnswer={() => {}} />,
  );
  expect(container).toHaveTextContent(/^You allowed: bun run test$/);
  expect(screen.queryAllByRole("button")).toEqual([]);
});

test("expired permission shows no buttons", () => {
  render(<PermissionCard item={item("expired")} client="claude" onAnswer={() => {}} />);
  expect(screen.queryAllByRole("button")).toEqual([]);
  expect(screen.getByText(en.chat.permission.expired)).toBeInTheDocument();
});
