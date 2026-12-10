/** Tests for the sidebar's "In messages" search results. */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import en from "../../i18n/en.json";
import type { SearchHit } from "../../lib/api";
import { MessageHits } from "./MessageHits";

/** A hit for session `n`. */
const hit = (n: number): SearchHit => ({
  sessionId: `s${n}`,
  projectId: "p1",
  accountId: "a1",
  title: `Session ${n}`,
  client: "claude",
  snippet: `…the PATH number ${n}…`,
  seq: n + 10,
});

/** Renders the results for `query` and lets the debounce run. */
async function show(query: string, hits: SearchHit[]) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const search = vi.fn(async () => hits);
  const onOpen = vi.fn();
  render(
    <MessageHits
      query={query}
      search={search}
      projectName={() => "nexum"}
      colorOf={() => "#d97757"}
      onOpen={onOpen}
    />,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  vi.useRealTimers();
  return { search, onOpen };
}

test("one character searches nothing", async () => {
  const { search } = await show("p", [hit(1)]);
  expect(search).not.toHaveBeenCalled();
  expect(screen.queryByText(en.sidebar.inMessages)).toBeNull();
});

test("hits show the session, project and snippet, and open the session", async () => {
  const { search, onOpen } = await show("path", [hit(1)]);
  expect(search).toHaveBeenCalledWith("path");
  expect(screen.getByText(en.sidebar.inMessages)).toBeInTheDocument();
  expect(screen.getByText("…the PATH number 1…")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /Session 1/ }));
  expect(onOpen).toHaveBeenCalledWith("s1", 11);
});

test("past five hits a button shows the rest", async () => {
  await show(
    "path",
    Array.from({ length: 8 }, (_, i) => hit(i + 1)),
  );
  expect(screen.queryByText("Session 6")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
  expect(screen.getByText("Session 8")).toBeInTheDocument();
});
