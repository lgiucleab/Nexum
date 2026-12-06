/** Tests for the message composer. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import en from "../../i18n/en.json";
import type { Account } from "../../lib/api";
import { Composer, type ComposerProps } from "./Composer";

const account: Account = {
  id: "a1",
  client: "claude",
  name: "Work",
  color: "#d97757",
  configDir: null,
  createdAt: 1,
};
/** Composer props for an idle session, with overrides. */
const props = (extra: Partial<ComposerProps> = {}): ComposerProps => ({
  account,
  accounts: [account],
  isDraft: false,
  running: false,
  options: { model: null, effort: null, permissionMode: null },
  context: null,
  onSend: vi.fn(async () => true),
  onStop: vi.fn(),
  onOptions: vi.fn(),
  onAccount: vi.fn(),
  ...extra,
});

test("composer sends on Enter and keeps Shift+Enter as newline", async () => {
  const p = props();
  render(<Composer {...p} />);
  const box = screen.getByRole("textbox");
  await userEvent.type(box, "line one{Shift>}{Enter}{/Shift}line two");
  expect(p.onSend).not.toHaveBeenCalled();
  await userEvent.type(box, "{Enter}");
  expect(p.onSend).toHaveBeenCalledWith("line one\nline two");
  expect(box).toHaveValue("");
});

test("composer keeps the text when sending fails", async () => {
  const p = props({ onSend: vi.fn(async () => false) });
  render(<Composer {...p} />);
  await userEvent.type(screen.getByRole("textbox"), "hello{Enter}");
  expect(screen.getByRole("textbox")).toHaveValue("hello");
});

test("composer shows Stop while the session is running", async () => {
  const p = props({ running: true });
  render(<Composer {...p} />);
  await userEvent.click(screen.getByRole("button", { name: en.chat.stop }));
  expect(p.onStop).toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: en.chat.send })).toBeNull();
});

test("draft cannot send until an account is chosen", async () => {
  const p = props({ isDraft: true, account: undefined });
  render(<Composer {...p} />);
  await userEvent.type(screen.getByRole("textbox"), "hi{Enter}");
  expect(p.onSend).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: en.chat.send })).toBeDisabled();
  expect(screen.getByRole("button", { name: en.chat.pickAccount })).toBeInTheDocument();
});

test("context use is shown as a percentage", () => {
  render(<Composer {...props({ context: 0.22 })} />);
  expect(screen.getByText("22% context")).toBeInTheDocument();
});
