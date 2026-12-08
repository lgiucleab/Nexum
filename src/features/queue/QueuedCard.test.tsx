/** Tests for the queued-prompt card at the end of a chat. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import en from "../../i18n/en.json";
import type { QueueItem } from "../../lib/api";
import { QueuedCard } from "./QueuedCard";

const item = (originDevice: string | null): QueueItem => ({
  id: "q1",
  sessionId: "s1",
  prompt: "Now add tests for the expiry path",
  runAfter: new Date(2026, 11, 8, 14, 5).getTime(),
  window: "five_hour",
  originDevice,
  createdAt: 0,
});

test("shows the prompt, the send time and which device sends it", () => {
  render(
    <QueuedCard
      item={item(null)}
      account="Main"
      canSendNow
      onCancel={vi.fn()}
      onSendNow={vi.fn()}
    />,
  );
  expect(screen.getByText(/Now add tests/)).toBeInTheDocument();
  expect(screen.getByText(/(14|2):05/)).toBeInTheDocument();
  expect(screen.getByText(en.queue.fromThisDevice)).toBeInTheDocument();
});

test("another device's item says so; Cancel and Send now call back", async () => {
  const onCancel = vi.fn();
  const onSendNow = vi.fn();
  render(
    <QueuedCard
      item={item("d2")}
      account="Main"
      canSendNow
      onCancel={onCancel}
      onSendNow={onSendNow}
    />,
  );
  expect(screen.getByText(en.queue.fromOtherDevice)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: en.queue.cancel }));
  await userEvent.click(screen.getByRole("button", { name: en.queue.sendNow }));
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onSendNow).toHaveBeenCalledOnce();
});

test("an item another device is sending says so and can't be sent from here", () => {
  render(
    <QueuedCard
      item={item(null)}
      account="Main"
      canSendNow
      lost
      onCancel={vi.fn()}
      onSendNow={vi.fn()}
    />,
  );
  expect(screen.getByText(en.queue.sendingElsewhere)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: en.queue.sendNow })).toBeNull();
});

test("Send now is disabled while the chat can't take it", () => {
  render(
    <QueuedCard
      item={item(null)}
      account="Main"
      canSendNow={false}
      onCancel={vi.fn()}
      onSendNow={vi.fn()}
    />,
  );
  expect(screen.getByRole("button", { name: en.queue.sendNow })).toBeDisabled();
});
