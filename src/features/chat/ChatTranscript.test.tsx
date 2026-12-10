/** Tests for the scrolling transcript. */
import { render, screen } from "@testing-library/react";
import en from "../../i18n/en.json";
import { expect, test, vi } from "vitest";
import type { AgentEvent } from "../../lib/api";
import { ChatTranscript } from "./ChatTranscript";
import { buildTranscript } from "./transcript";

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
