/** Tests for the model menu: newest models, older ones, other AIs, the effort pane and the account switch pane. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import "../../i18n";
import type { Account } from "../../lib/api";
import { effortStops } from "./effort";
import { ModelMenu, type ModelMenuProps } from "./ModelMenu";
import { MODELS } from "./models";
import { switchTargets } from "./switchTargets";

const acc = (id: string, client: Account["client"], name: string): Account => ({
  id,
  client,
  name,
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
});
const accounts = [
  acc("ow", "open_code", "Home"),
  acc("xw", "codex", "Work"),
  acc("cw", "claude", "Work"),
  acc("cp", "claude", "Personal"),
];
const signedIn = { signedIn: true, method: null };

/** Menu props for a Claude chat on "Claude · Work", with overrides. */
const props = (extra: Partial<ModelMenuProps> = {}): ModelMenuProps => ({
  label: "Model",
  client: "claude",
  models: [null, ...MODELS.claude.main.map((m) => m.id)],
  more: MODELS.claude.more.map((m) => m.id),
  model: null,
  onModel: vi.fn(),
  stops: effortStops("claude"),
  effort: "medium",
  onEffortInput: vi.fn(),
  onEffortCommit: vi.fn(),
  targets: switchTargets(accounts, { cw: signedIn, cp: signedIn, ow: "unknown" }, "cw"),
  onSwitch: vi.fn(),
  ...extra,
});

test("picks by number", async () => {
  const p = props();
  render(<ModelMenu {...p} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  await userEvent.keyboard("2");
  expect(p.onModel).toHaveBeenCalledWith("claude-opus-5-5");
});

test("effort row opens slider", async () => {
  render(<ModelMenu {...props()} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  await userEvent.click(screen.getByRole("menuitem", { name: /Effort/ }));
  expect(screen.getByRole("slider")).toBeInTheDocument();
});

test("no effort row for opencode", async () => {
  render(<ModelMenu {...props({ stops: null })} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  expect(screen.queryByText("Effort")).toBeNull();
});

test("Switch account lists accounts by provider", async () => {
  render(<ModelMenu {...props()} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  await userEvent.click(screen.getByRole("menuitem", { name: /Switch account/ }));
  expect(screen.getByText("Switch account or provider")).toBeInTheDocument();
  const rows = screen.getAllByRole("option").map((r) => r.getAttribute("aria-label"));
  expect(rows).toEqual(["Claude · Work", "Claude · Personal", "Codex · Work", "OpenCode · Home"]);
  expect(screen.getByText("This chat")).toBeInTheDocument();
  expect(screen.getByRole("option", { name: /Codex · Work/ })).toHaveTextContent(
    "Chat coming soon",
  );
  expect(screen.getByRole("option", { name: /Codex · Work/ })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("picking an account hands off", async () => {
  const p = props();
  render(<ModelMenu {...p} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  await userEvent.click(screen.getByRole("menuitem", { name: /Switch account/ }));
  await userEvent.click(screen.getByRole("option", { name: /Claude · Work/ }));
  await userEvent.click(screen.getByRole("option", { name: /Codex · Work/ }));
  expect(p.onSwitch).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("option", { name: /Claude · Personal/ }));
  expect(p.onSwitch).toHaveBeenCalledWith("cp");
});

test("the main rows are the newest models; More models lists the older ones", async () => {
  const p = props();
  render(<ModelMenu {...p} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  for (const name of ["Opus 5.5", "Sonnet 5.5", "Fable 5.2", "Haiku 5.5"])
    expect(screen.getByRole("menuitem", { name: new RegExp(name) })).toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: /Opus 4\.8/ })).toBeNull();
  await userEvent.click(screen.getByRole("menuitem", { name: /More models/ }));
  await userEvent.click(screen.getByRole("menuitem", { name: /Opus 4\.8/ }));
  expect(p.onModel).toHaveBeenCalledWith("claude-opus-4-8");
});

test("other AIs show their newest models; picking one hands the chat off with that model", async () => {
  const p = props();
  render(<ModelMenu {...p} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  // OpenCode's models are only known once it runs: its default is offered.
  await userEvent.click(screen.getByRole("menuitem", { name: /OpenCode.*Default/ }));
  expect(p.onSwitch).toHaveBeenCalledWith("ow", null);
});

test("an AI without a chat yet shows its models greyed", async () => {
  const p = props();
  render(<ModelMenu {...p} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  const gpt = screen.getByRole("menuitem", { name: /GPT-5\.6$/ });
  expect(gpt).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(gpt);
  expect(p.onSwitch).not.toHaveBeenCalled();
});

test("signed_out_account_is_greyed", async () => {
  const targets = switchTargets(
    accounts,
    { cw: signedIn, cp: { signedIn: false, method: null } },
    "cw",
  );
  expect(targets.find((x) => x.account.id === "cp")?.state).toBe("signedOut");
  // Unknown status is not known to be signed out.
  expect(targets.find((x) => x.account.id === "ow")?.state).toBe("ok");
  const p = props({ targets });
  render(<ModelMenu {...p} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  await userEvent.click(screen.getByRole("menuitem", { name: /Switch account/ }));
  const row = screen.getByRole("option", { name: /Claude · Personal/ });
  expect(row).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(row);
  expect(p.onSwitch).not.toHaveBeenCalled();
});

test("without onSwitch (mid-reply) every account row is greyed", async () => {
  render(<ModelMenu {...props({ onSwitch: undefined })} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  await userEvent.click(screen.getByRole("menuitem", { name: /Switch account/ }));
  expect(screen.getByRole("option", { name: /Claude · Personal/ })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("the panes open above the menu on a narrow window", async () => {
  act(() => void (window.innerWidth = 500));
  render(<ModelMenu {...props()} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  fireEvent.mouseEnter(screen.getByRole("menuitem", { name: /Switch account/ }));
  expect(screen.getByText("Switch account or provider").parentElement).toHaveClass("bottom-full");
  act(() => void (window.innerWidth = 1024));
});

test("available accounts show their 5-hour usage, highlighted from 90 %", async () => {
  const snap = (pct: number) => ({
    ts: 1,
    status: null,
    costUsd: null,
    usage: { five_hour_pct: pct } as never,
  });
  const targets = switchTargets(accounts, { cw: signedIn, cp: signedIn, ow: "unknown" }, "cw", {
    cp: snap(93.4),
    ow: snap(40),
  });
  render(<ModelMenu {...props({ targets })} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  await userEvent.click(screen.getByRole("menuitem", { name: /Switch account/ }));
  const high = screen.getByText("93% used");
  expect(screen.getByRole("option", { name: /Claude · Personal/ })).toContainElement(high);
  expect(high).toHaveClass("text-warn-text");
  expect(screen.getByText("40% used")).not.toHaveClass("text-warn-text");
});

test("on a wide window the panes open to the left, toward the composer, not off-screen", async () => {
  // The model chip sits at the composer's right edge, so a pane to its right would leave the window.
  render(<ModelMenu {...props()} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  fireEvent.mouseEnter(screen.getByRole("menuitem", { name: /Switch account/ }));
  expect(screen.getByText("Switch account or provider").parentElement).toHaveClass("right-full");
});

test("the side panes sit outside any scrolling box, so they aren't clipped", async () => {
  // A pane opens beside the menu; a scrolling ancestor would cut it off (jsdom can't see that).
  render(<ModelMenu {...props()} />);
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  for (const name of [/More models/, /Effort/, /Switch account/]) {
    fireEvent.mouseEnter(screen.getByRole("menuitem", { name }));
    const pane = document.querySelector("[role=menu] > div.absolute");
    expect(pane).not.toBeNull();
    for (let el = pane?.parentElement; el && el !== document.body; el = el.parentElement)
      expect(el.className).not.toMatch(/overflow-(y-)?(auto|hidden|scroll)/);
  }
});
