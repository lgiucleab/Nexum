/** Tests for the scrolling transcript. */
import { render } from "@testing-library/react";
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
