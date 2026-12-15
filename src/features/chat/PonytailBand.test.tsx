/** Tests for the ponytail band above the composer. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { beforeEach, expect, test, vi } from "vitest";
import type { PonytailBand as Band } from "../../lib/api";
import * as api from "../../lib/api";
import { PonytailBand, duration, testsText } from "./PonytailBand";

vi.mock("../../lib/api", () => ({ ponytailBand: vi.fn(), ponytailBoard: vi.fn() }));

const band: Band = {
  level: "full",
  costUsd: 3.12,
  turns: 7,
  agentMinutes: 14.1,
  tokensTotal: 4_100_000,
  reusePct: 71,
  reused: 5,
  created: 2,
  callersOpen: 2,
  tests: "12 passed",
};

beforeEach(() => localStorage.clear());

/** Renders the band with `b` from the backend. */
async function show(b: Band | null, running = false) {
  vi.mocked(api.ponytailBand).mockResolvedValue(b);
  const onSend = vi.fn();
  const view = render(
    <PonytailBand sessionId="s1" running={running} turnCosts={[0.3, 1, 0.44]} onSend={onSend} />,
  );
  if (b) await screen.findByTestId("ponytail-band");
  return { onSend, view };
}

test("duration reads like ponytail's", () => {
  expect(duration(48_000)).toBe("48s");
  expect(duration(846_000)).toBe("14m 06s");
  expect(duration(32_880_000)).toBe("9h 8m");
});

test("test labels: passed and failed count, not run hides the column", () => {
  const t = i18n.t.bind(i18n);
  expect(testsText("12 passed", t)).toEqual({ text: "12 passed", ok: true });
  expect(testsText("1 failed", t)?.ok).toBe(false);
  expect(testsText("not run", t)).toBeNull();
});

test("nothing shows when ponytail is not running in the chat", async () => {
  const { view } = await show(null);
  await vi.waitFor(() => expect(api.ponytailBand).toHaveBeenCalledWith("s1"));
  expect(view.container).toBeEmptyDOMElement();
});

test("details show every column on one row", async () => {
  await show(band);
  for (const text of ["$3.12", "4.1M", "14m 06s", "71%", "2 open", "12 passed", "5 used · 2 new"])
    expect(screen.getByText(text)).toBeInTheDocument();
  expect(screen.getByText("last $0.44 · ⌀ $0.45")).toBeInTheDocument();
});

test("reuse, callers and tests stay hidden until they have something to say", async () => {
  await show({ ...band, reusePct: null, callersOpen: 0, tests: "not run" });
  expect(screen.queryByText("reuse")).toBeNull();
  expect(screen.queryByText("callers")).toBeNull();
  expect(screen.queryByText("tests")).toBeNull();
});

test("a level pill sends ponytail's level command; the current one does nothing", async () => {
  const { onSend } = await show(band);
  await userEvent.click(screen.getByRole("button", { name: "lite" }));
  expect(onSend).toHaveBeenCalledWith("/ponytail:ponytail lite");
  await userEvent.click(screen.getByRole("button", { name: "full" }));
  expect(onSend).toHaveBeenCalledTimes(1);
});

test("Review sends ponytail's review command", async () => {
  const { onSend } = await show(band);
  await userEvent.click(screen.getByRole("button", { name: "Review" }));
  expect(onSend).toHaveBeenCalledWith("/ponytail:ponytail-review");
});

test("while a reply runs the band keeps its last numbers and the sending buttons wait", async () => {
  const { view, onSend } = await show(band);
  view.rerender(<PonytailBand sessionId="s1" running turnCosts={[0.3, 1, 0.44]} onSend={onSend} />);
  expect(screen.getByRole("button", { name: "Audit" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Board" })).toBeEnabled();
});

test("Compact folds it to one line and is remembered", async () => {
  await show(band);
  await userEvent.click(screen.getByRole("button", { name: "Compact" }));
  expect(screen.getByText("⚠ 2 callers open")).toBeInTheDocument();
  expect(localStorage.getItem("nexum.ponytailCompact")).toBe("1");
  await userEvent.click(screen.getByRole("button", { name: "Details" }));
  expect(screen.getByText("12 passed")).toBeInTheDocument();
});
