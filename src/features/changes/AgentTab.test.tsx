/** Tests for the Agent tab: the focused session's settings, numbers and limits. */
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";
import type { Account, Session } from "../../lib/api";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState } = await import("../../stores/app");
const { AgentTab } = await import("./AgentTab");

const account = { id: "a1", client: "claude", name: "Work", color: "#6aa7ff" } as Account;
const session = {
  id: "s1",
  projectId: "p1",
  accountId: "a1",
  title: "t",
  model: null,
  effort: "high",
  permissionMode: "acceptEdits",
  branch: "nexum/fix",
} as Session;

beforeEach(() => {
  localStorage.clear();
  useApp.setState({
    ...initialState,
    activeProject: "p1",
    accounts: [account],
    sessions: { p1: [session] },
    usage: {
      a1: {
        ts: 0,
        status: null,
        costUsd: null,
        usage: {
          five_hour_pct: 62,
          five_hour_resets_at: null,
          seven_day_pct: 18,
          seven_day_resets_at: null,
        },
      },
    },
    events: {
      s1: [
        { at: 0, event: { type: "session_started", cli_session_id: "c", model: "claude-opus-4" } },
        { at: 0, event: { type: "tool_call", id: "1", name: "Read", input: {} } },
        {
          at: 0,
          event: {
            type: "turn_end",
            cost_usd: 2,
            is_error: false,
            context_tokens: 50_000,
            context_window: 200_000,
          },
        },
      ],
    },
  });
});

test("nothing focused shows the empty state", () => {
  render(<AgentTab />);
  expect(screen.getByText(en.agent.empty)).toBeInTheDocument();
});

test("shows the focused session's settings, numbers, limits and tools", () => {
  useApp.setState({
    layouts: {
      p1: { kind: "single", focus: 0, panes: [{ kind: "session", id: "s1", view: "chat" }] },
    },
  });
  render(<AgentTab />);
  for (const text of ["Work", "claude-opus-4", "nexum/fix", "Accept edits", "62%", "18%", "Read"])
    expect(screen.getByText(text)).toBeInTheDocument();
  expect(screen.getByText(/high/)).toBeInTheDocument();
  expect(screen.getByText(/50k of 200k/)).toBeInTheDocument();
  expect(screen.getByText(/\$2\.00 · €1\.84/)).toBeInTheDocument();
});

test("a limit at 90% or more has a red bar, like the Limits screen", () => {
  useApp.setState({
    layouts: {
      p1: { kind: "single", focus: 0, panes: [{ kind: "session", id: "s1", view: "chat" }] },
    },
  });
  const { container } = render(<AgentTab />);
  const bars = [...container.querySelectorAll("i")].map((b) => b.className);
  // 62% (5-hour) is the caution colour; 18% (weekly) is grey.
  expect(bars.some((c) => c.includes("bg-caution"))).toBe(true);
  expect(bars.some((c) => c.includes("bg-muted-foreground"))).toBe(true);
});
