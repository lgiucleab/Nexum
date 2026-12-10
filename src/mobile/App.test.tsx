/** Tests for the phone app's screens, driven through a fake link to the desktop. */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import en from "../i18n/en.json";
import { App } from "./App";
import type { Handlers, SessionRow } from "./link";

/** A fake connector: records what the app sends and lets the test talk back. */
function fake() {
  const sent: object[] = [];
  let h: Handlers | null = null;
  const connect = (handlers: Handlers) => {
    h = handlers;
    return { send: (m: object) => void sent.push(m), close: () => {} };
  };
  const say = (m: object) => act(() => h!.onMessage(m as never));
  const state = (s: Parameters<Handlers["onState"]>[0]) => act(() => h!.onState(s));
  return { connect, sent, say, state };
}

const row = (id: string, state: SessionRow["state"], at: number): SessionRow => ({
  id,
  title: `Session ${id}`,
  project: "nexum",
  client: "claude",
  color: "#d97757",
  state,
  line: `line ${id}`,
  at,
});

test("no key shows pairing help", () => {
  render(<App connect={null} />);
  expect(screen.getByText(en.mobile.pairTitle)).toBeInTheDocument();
});

test("the sessions list puts waiting ones first", async () => {
  const f = fake();
  render(<App connect={f.connect} />);
  await f.state("online");
  expect(f.sent).toContainEqual({ type: "sessions" });
  await f.say({ type: "sessions", sessions: [row("a", "idle", 2), row("b", "waiting", 1)] });
  const titles = screen.getAllByRole("button").map((b) => b.textContent ?? "");
  expect(titles.findIndex((x) => x.includes("Session b"))).toBeLessThan(
    titles.findIndex((x) => x.includes("Session a")),
  );
  expect(screen.getByText(en.mobile.online)).toBeInTheDocument();
});

test("opening a session asks for its history, shows it, and sends", async () => {
  const f = fake();
  render(<App connect={f.connect} />);
  await f.state("online");
  await f.say({ type: "sessions", sessions: [row("b", "waiting", 1)] });
  await userEvent.click(screen.getByRole("button", { name: /Session b/ }));
  expect(f.sent).toContainEqual({ type: "history", id: "b" });
  await f.say({
    type: "history",
    id: "b",
    events: [{ type: "user_message", text: "hello from the desk", attachments: [] }],
  });
  expect(screen.getByText("hello from the desk")).toBeInTheDocument();
  await f.say({ type: "event", id: "b", event: { type: "text_delta", text: "live reply" } });
  expect(screen.getByText("live reply")).toBeInTheDocument();
  await userEvent.type(screen.getByRole("textbox"), "run the tests");
  await userEvent.click(screen.getByRole("button", { name: en.mobile.send }));
  expect(f.sent).toContainEqual({ type: "send", id: "b", text: "run the tests" });
});

test("offline and unpaired states are shown", async () => {
  const f = fake();
  render(<App connect={f.connect} />);
  await f.state("offline");
  expect(screen.getByText(en.mobile.offline)).toBeInTheDocument();
  await f.state("unpaired");
  expect(screen.getByText(en.mobile.pairTitle)).toBeInTheDocument();
});

test("errors from the desktop show translated", async () => {
  const f = fake();
  render(<App connect={f.connect} />);
  await f.state("online");
  await f.say({ type: "error", code: "session.busy" });
  expect(screen.getByRole("alert")).toHaveTextContent(en.errors.session.busy);
});
