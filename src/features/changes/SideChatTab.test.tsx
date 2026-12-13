/** Tests for the right panel's Side chat tab: following the focused chat, ⌘; and Esc, and the
 * buttons that fill a composer without sending. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";
import type { AgentEvent } from "../../lib/api";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false, attach() {}, detach() {} },
}));
const { useApp, initialState } = await import("../../stores/app");
const { TooltipProvider } = await import("../../components/ui/tooltip");
const { RightPanel } = await import("./RightPanel");
const { MENTION_EVENT } = await import("../chat/mentions");
const { account, project, session } = await import("../panes/testing");

/** A side chat's stored answer. */
const answered = (text: string) => [
  { event: { type: "text_delta", text } as AgentEvent, at: 1 },
  { event: { type: "turn_end", cost_usd: null, is_error: false } as AgentEvent, at: 2 },
];
const pane = (id: string) => ({ kind: "session" as const, id, view: "chat" as const });
const sendSide = vi.fn(async () => true);
const send = vi.fn(async () => true);
const sideContext = vi.fn(async () => "Context from the main chat:\n\nThe rail.");

/** A stand-in for the main chat's composer: what reached it, and whether it took focus. */
const mainBox = { got: [] as string[], focused: 0 };

beforeEach(() => {
  localStorage.clear();
  sendSide.mockClear();
  send.mockClear();
  mainBox.got = [];
  mainBox.focused = 0;
  useApp.setState({
    ...initialState,
    activeProject: "p1",
    projects: [project],
    accounts: [account, { ...account, id: "a2", name: "Home" }],
    sessions: {
      p1: [
        session("s1", { accountId: "a2" }),
        session("s2"),
        session("x1", { parentSessionId: "s1", permissionMode: "plan" }),
        session("x2", { parentSessionId: "s2", permissionMode: "plan" }),
      ],
    },
    events: { s1: [], s2: [], x1: answered("Answer one"), x2: answered("Answer two") },
    layouts: { p1: { kind: "two", panes: [pane("s1"), pane("s2")], focus: 0 } },
    rightPanel: true,
    panelTabs: { p1: { tabs: [{ id: "t", kind: "sidechat" }], active: "t" } },
    sendSide,
    send,
    sideContext,
  });
});

/** Listens as the main composers do (ids s1, s2). */
function mainComposer(e: Event) {
  const d = (e as CustomEvent<{ id: string; text?: string; received?: boolean }>).detail;
  if (d.id !== "s1" && d.id !== "s2") return;
  d.received = true;
  if (d.text) mainBox.got.push(d.text);
  mainBox.focused++;
}

/** The panel with a plain text field standing for the main composer. */
function renderPanel() {
  window.addEventListener(MENTION_EVENT, mainComposer);
  const r = render(
    <TooltipProvider>
      <textarea />
      <RightPanel />
    </TooltipProvider>,
  );
  return { ...r, unlisten: () => window.removeEventListener(MENTION_EVENT, mainComposer) };
}

test("the tab shows the focused chat's side chat, and switching panes switches it", () => {
  const { unlisten } = renderPanel();
  expect(screen.getByRole("tab")).toHaveTextContent(en.changes.sidechat);
  expect(screen.getByText("Answer one")).toBeInTheDocument();
  act(() => useApp.getState().focusPane(1));
  expect(screen.getByText("Answer two")).toBeInTheDocument();
  expect(screen.queryByText("Answer one")).toBeNull();
  // The label never names the main chat.
  expect(screen.getByRole("tab")).toHaveTextContent(en.changes.sidechat);
  unlisten();
});

test("Send to main chat fills the main composer and sends nothing", async () => {
  const { unlisten } = renderPanel();
  await userEvent.click(screen.getByRole("button", { name: en.sidechat.sendToMain }));
  expect(mainBox.got).toEqual(["Answer one"]);
  expect(send).not.toHaveBeenCalled();
  expect(sendSide).not.toHaveBeenCalled();
  unlisten();
});

test("a blank side chat preselects the main chat's account and Plan mode; Ask fills its box", async () => {
  useApp.getState().newSideChat("s1");
  const { unlisten } = renderPanel();
  expect(screen.getByText(en.sidechat.empty)).toBeInTheDocument();
  // The composer's mode pill says Plan.
  expect(screen.getByText(en.chat.options.plan)).toBeInTheDocument();
  // The account pill shows the main chat's account (Home), picked by hand only.
  expect(screen.getAllByText("Home").length).toBeGreaterThan(0);
  await userEvent.click(screen.getByRole("button", { name: en.sidechat.ask }));
  expect(sideContext).toHaveBeenCalledWith("s1", "a2");
  const box = screen.getByPlaceholderText(en.chat.placeholder) as HTMLTextAreaElement;
  expect(box.value).toBe("Context from the main chat:\n\nThe rail.");
  expect(sendSide).not.toHaveBeenCalled();
  // Sending is the user's own Enter: the first message goes through sendSide with Plan mode.
  fireEvent.keyDown(box, { key: "Enter" });
  expect(sendSide).toHaveBeenCalledWith(
    "s1",
    { accountId: "a2", model: null, effort: null, permissionMode: "plan" },
    "Context from the main chat:\n\nThe rail.",
    [],
  );
  unlisten();
});

test("Ctrl+; opens the tab and focuses the side composer; again, or Esc, goes back", async () => {
  useApp.setState({ panelTabs: { p1: { tabs: [{ id: "t", kind: "changes" }], active: "t" } } });
  const { unlisten } = renderPanel();
  const press = () =>
    act(() => {
      fireEvent.keyDown(document, { key: ";", ctrlKey: true });
    });
  press();
  await act(() => new Promise((r) => requestAnimationFrame(r)));
  const box = screen.getByPlaceholderText(en.chat.placeholder);
  expect(box).toHaveFocus();
  expect(useApp.getState().panelTabs.p1.tabs.map((t) => t.kind)).toEqual(["changes", "sidechat"]);
  press();
  expect(mainBox.focused).toBe(1);
  expect(useApp.getState().rightPanel).toBe(true);
  box.focus();
  fireEvent.keyDown(box, { key: "Escape" });
  expect(mainBox.focused).toBe(2);
  unlisten();
});

test("for a draft pane the tab offers to start in the project's folder", async () => {
  useApp.setState({
    layouts: { p1: { kind: "single", panes: [{ kind: "draft", projectId: "p1" }], focus: 0 } },
  });
  const { unlisten } = renderPanel();
  expect(screen.getByText(en.sidechat.noChat)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: en.sidechat.startInFolder }));
  expect(screen.getByText(en.sidechat.inFolder)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: en.sidechat.ask })).toBeNull();
  unlisten();
});
