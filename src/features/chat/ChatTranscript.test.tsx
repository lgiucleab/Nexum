/** Tests for the scrolling transcript. */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import en from "../../i18n/en.json";
import { expect, test, vi } from "vitest";
import type { AgentEvent } from "../../lib/api";
import { ChatTranscript } from "./ChatTranscript";
import { buildTranscript } from "./transcript";

vi.mock("../../lib/api", () => ({
  attachmentsRead: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
}));

/** How many times each reply text went through the Markdown parser. */
const parsed: string[] = [];
vi.mock("react-markdown", () => ({
  default: ({ children }: { children: string }) => {
    parsed.push(children);
    return children;
  },
}));

/** Transcript items for these text replies, each in its own turn. */
const items = (...texts: string[]) =>
  buildTranscript(
    texts.flatMap((text, i): { event: AgentEvent; at: number }[] => [
      { event: { type: "text_delta", text }, at: i },
      { event: { type: "turn_end", cost_usd: null, is_error: false }, at: i },
    ]),
  );

test("streaming into the last reply does not re-parse earlier replies", () => {
  const { rerender } = render(
    <ChatTranscript items={items("first", "sec")} client="claude" onAnswer={() => {}} />,
  );
  rerender(<ChatTranscript items={items("first", "second")} client="claude" onAnswer={() => {}} />);
  expect(parsed.filter((t) => t === "first")).toHaveLength(1);
});

test("a user message shows its attachments; synced ones say where they are", () => {
  const user: AgentEvent = {
    type: "user_message",
    text: "look",
    attachments: [
      { name: "notes.md", mime: "text/markdown", path: "/data/attachments/s1/notes.md" },
      { name: "shot.png", mime: "image/png" },
    ],
  };
  render(
    <ChatTranscript
      items={buildTranscript([{ event: user, at: 1 }])}
      client="claude"
      onAnswer={() => {}}
    />,
  );
  expect(screen.getByText("notes.md")).toBeInTheDocument();
  expect(screen.getByText("shot.png")).toBeInTheDocument();
  expect(screen.getByText(en.chat.attach.elsewhere)).toBeInTheDocument();
});

test("clicking a sent image opens it larger", async () => {
  URL.createObjectURL = vi.fn(() => "blob:img");
  URL.revokeObjectURL = vi.fn();
  const user: AgentEvent = {
    type: "user_message",
    text: "look",
    attachments: [{ name: "shot.png", mime: "image/png", path: "/data/attachments/s1/shot.png" }],
  };
  render(
    <ChatTranscript
      items={buildTranscript([{ event: user, at: 1 }])}
      client="claude"
      onAnswer={() => {}}
    />,
  );
  await userEvent.click(await screen.findByRole("button", { name: en.chat.attach.open }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("img", { name: "shot.png" })).toBeInTheDocument();
});

test("a jump scrolls to the item holding that event and marks it", () => {
  const scrolled: string[] = [];
  Element.prototype.scrollIntoView = function () {
    scrolled.push(this.textContent ?? "");
  };
  const events: AgentEvent[] = [
    { type: "user_message", text: "first question" },
    { type: "text_delta", text: "first answer" },
    { type: "turn_end", cost_usd: null, is_error: false },
    { type: "user_message", text: "second question" },
    { type: "text_delta", text: "second answer, part one. " },
    { type: "text_delta", text: "Part two." },
  ];
  const onJumped = vi.fn();
  render(
    <ChatTranscript
      items={buildTranscript(events.map((event, at) => ({ event, at })))}
      client="claude"
      onAnswer={() => {}}
      jumpTo={5}
      onJumped={onJumped}
    />,
  );
  // Event 5 was merged into the reply that starts at event 4.
  expect(scrolled[scrolled.length - 1]).toContain("second answer, part one.");
  expect(onJumped).toHaveBeenCalled();
  expect(screen.getByText(/second answer, part one/).closest("[data-jumped]")).not.toBeNull();
});

test("a jump waits until the history holding that event has loaded", () => {
  const onJumped = vi.fn();
  render(
    <ChatTranscript
      items={[]}
      client="claude"
      onAnswer={() => {}}
      jumpTo={3}
      onJumped={onJumped}
    />,
  );
  expect(onJumped).not.toHaveBeenCalled();
});
