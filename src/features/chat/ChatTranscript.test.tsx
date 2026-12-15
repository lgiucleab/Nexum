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

/** A finished turn that used a tool and answered. */
const workedTurn = () =>
  buildTranscript(
    (
      [
        { type: "user_message", text: "question" },
        { type: "tool_call", id: "t1", name: "Read", input: { file_path: "/p/a.rs" } },
        { type: "tool_result", id: "t1", output: "fn a()", is_error: false },
        { type: "text_delta", text: "answer" },
        { type: "turn_end", cost_usd: null, is_error: false, duration_ms: 134000 },
      ] as AgentEvent[]
    ).map((event, at) => ({ event, at })),
  );

test("fold is closed when the turn ended and opens on click", async () => {
  render(<ChatTranscript items={workedTurn()} client="claude" onAnswer={() => {}} />);
  const fold = screen.getByRole("button", { name: /Worked for 2m 14s/ });
  expect(fold).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText("a.rs")).toBeNull();
  await userEvent.click(fold);
  expect(fold).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("a.rs")).toBeInTheDocument();
});

test("answer has no bubble, user message has one", () => {
  render(<ChatTranscript items={workedTurn()} client="claude" onAnswer={() => {}} />);
  expect(screen.getByText("question").closest(".bg-bubble")).not.toBeNull();
  expect(screen.getByText("answer").closest(".bg-bubble")).toBeNull();
});

test("the changed-files card sums the turn and opens the diff", async () => {
  const onOpenDiff = vi.fn();
  const events: AgentEvent[] = [
    { type: "diff", path: "a.rs", unified: "@@ -1 +1,2 @@\n+a\n+b\n-c" },
    { type: "text_delta", text: "done" },
    { type: "turn_end", cost_usd: null, is_error: false },
  ];
  render(
    <ChatTranscript
      items={buildTranscript(events.map((event, at) => ({ event, at })))}
      client="claude"
      onAnswer={() => {}}
      onOpenDiff={onOpenDiff}
    />,
  );
  expect(screen.getByText("Changed 1 file")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /View changes/ }));
  expect(onOpenDiff).toHaveBeenCalled();
});

test("on a wide window the messages sit in a centred column", () => {
  const { container } = render(
    <ChatTranscript items={items("hello")} client="claude" onAnswer={() => {}} />,
  );
  const entry = container.querySelector("[data-key]");
  expect(entry).toHaveClass("mx-auto", "w-full", "max-w-[760px]");
});

test("a side chat's answer has Send to main chat, which hands over its text", async () => {
  const onSendText = vi.fn();
  render(
    <ChatTranscript
      items={items("An answer")}
      client="claude"
      onAnswer={() => {}}
      onSendText={onSendText}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: en.sidechat.sendToMain }));
  expect(onSendText).toHaveBeenCalledWith("An answer");
});

test("an ordinary chat's answers have no Send to main chat", () => {
  render(<ChatTranscript items={items("An answer")} client="claude" onAnswer={() => {}} />);
  expect(screen.queryByRole("button", { name: /main chat/ })).not.toBeInTheDocument();
});

test("while a reply runs, its changed-files card waits and Thinking shows after a send", () => {
  const ev = (event: AgentEvent, at: number) => ({ event, at });
  const done = buildTranscript([
    ev({ type: "user_message", text: "go" } as AgentEvent, 0),
    ev({ type: "diff", path: "a.rs", unified: "@@ -1 +1 @@\n+a\n-b" }, 1),
    ev({ type: "turn_end", cost_usd: null, is_error: false }, 2),
  ]);
  const { rerender } = render(
    <ChatTranscript items={done} client="claude" onAnswer={() => {}} running />,
  );
  expect(screen.queryByText("Changed 1 file")).toBeNull();
  rerender(<ChatTranscript items={done} client="claude" onAnswer={() => {}} running={false} />);
  expect(screen.getByText("Changed 1 file")).toBeInTheDocument();
  const sent = buildTranscript([ev({ type: "user_message", text: "go" } as AgentEvent, 0)]);
  rerender(<ChatTranscript items={sent} client="claude" onAnswer={() => {}} running />);
  expect(screen.getByText(en.chat.thinking)).toBeInTheDocument();
});

test("a message sent in view rises; a loaded history does not", () => {
  const ev = (text: string, at: number) => ({
    event: { type: "user_message", text } as AgentEvent,
    at,
  });
  const { rerender } = render(<ChatTranscript items={[]} client="claude" onAnswer={() => {}} />);
  const history = buildTranscript([ev("one", 0), ev("two", 1)]);
  rerender(<ChatTranscript items={history} client="claude" onAnswer={() => {}} />);
  expect(screen.getByText("two").parentElement).not.toHaveClass("animate-rise");
  const sent = buildTranscript([ev("one", 0), ev("two", 1), ev("three", 2)]);
  rerender(<ChatTranscript items={sent} client="claude" onAnswer={() => {}} />);
  expect(screen.getByText("three").parentElement).toHaveClass("animate-rise");
});
