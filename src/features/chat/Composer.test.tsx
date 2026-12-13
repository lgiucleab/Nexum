/** Tests for the message composer. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import en from "../../i18n/en.json";
import type { Account } from "../../lib/api";
import { TooltipProvider } from "../../components/ui/tooltip";
import { Composer, type ComposerProps } from "./Composer";

const account: Account = {
  id: "a1",
  client: "claude",
  name: "Work",
  color: "#d97757",
  configDir: null,
  icon: null,
  createdAt: 1,
};
/** Composer props for an idle session, with overrides. */
const props = (extra: Partial<ComposerProps> = {}): ComposerProps => ({
  account,
  accounts: [account],
  isDraft: false,
  running: false,
  options: { model: null, effort: null, permissionMode: null },
  context: null,
  onSend: vi.fn(async () => true),
  onStop: vi.fn(),
  onOptions: vi.fn(),
  onAccount: vi.fn(),
  stageFile: vi.fn(async (name: string) => `/staged/${name}`),
  ...extra,
});

test("composer sends on Enter and keeps Shift+Enter as newline", async () => {
  const p = props();
  render(<Composer {...p} />);
  const box = screen.getByRole("textbox");
  await userEvent.type(box, "line one{Shift>}{Enter}{/Shift}line two");
  expect(p.onSend).not.toHaveBeenCalled();
  await userEvent.type(box, "{Enter}");
  expect(p.onSend).toHaveBeenCalledWith("line one\nline two", []);
  expect(box).toHaveValue("");
});

test("composer keeps the text when sending fails", async () => {
  const p = props({ onSend: vi.fn(async () => false) });
  render(<Composer {...p} />);
  await userEvent.type(screen.getByRole("textbox"), "hello{Enter}");
  expect(screen.getByRole("textbox")).toHaveValue("hello");
});

test("composer shows Stop while the session is running", async () => {
  const p = props({ running: true });
  render(<Composer {...p} />);
  await userEvent.click(screen.getByRole("button", { name: en.chat.stop }));
  expect(p.onStop).toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: en.chat.send })).toBeNull();
});

test("draft cannot send until an account is chosen", async () => {
  const p = props({ isDraft: true, account: undefined });
  render(<Composer {...p} />);
  await userEvent.type(screen.getByRole("textbox"), "hi{Enter}");
  expect(p.onSend).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: en.chat.send })).toBeDisabled();
  expect(screen.getByRole("button", { name: en.chat.pickAccount })).toBeInTheDocument();
});

test("context use is shown as a ring labelled with the percentage", () => {
  render(
    <TooltipProvider>
      <Composer {...props({ context: 0.22 })} />
    </TooltipProvider>,
  );
  expect(screen.getByRole("img", { name: "22% context" })).toBeInTheDocument();
});

test("the model button shows the reported model and effort; the menu sets both", async () => {
  const p = props({ options: { model: null, effort: "high", permissionMode: null } });
  render(<Composer {...p} reportedModel="claude-opus-5-5" />);
  const button = screen.getByRole("button", { name: /^Opus 5\.5\s*High$/ });
  await userEvent.click(button);
  await userEvent.click(screen.getByRole("menuitem", { name: /Sonnet/ }));
  expect(p.onOptions).toHaveBeenCalledWith({ model: "sonnet" });
  await userEvent.click(button);
  await userEvent.click(screen.getByRole("menuitem", { name: /Effort/ }));
  const slider = screen.getByRole("slider");
  slider.focus();
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(p.onOptions).toHaveBeenCalledWith({ effort: "xhigh" });
});

test("while the chat is handed off the model button says so", () => {
  render(<Composer {...props()} handingOff />);
  expect(screen.getByRole("button", { name: en.chat.handOff.working })).toBeDisabled();
});

test("the send-later menu lists the windows and disables one with no reading", async () => {
  const p = props({
    queue: {
      windows: [
        { window: "five_hour", resetsAt: Date.now() + 3_600_000 },
        { window: "seven_day", resetsAt: null },
      ],
      onQueue: vi.fn(async () => true),
    },
  });
  render(<Composer {...p} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "later" } });
  await userEvent.click(screen.getByRole("button", { name: en.queue.sendLater }));
  const items = screen.getAllByRole("menuitem");
  expect(items[0]).toHaveTextContent(en.queue.fiveHour);
  expect(items[0]).not.toHaveAttribute("aria-disabled");
  expect(items[1]).toHaveTextContent(en.queue.noReading);
  expect(items[1]).toHaveAttribute("aria-disabled", "true");
});

test("queuing hands over the text and reset time, then clears the box", async () => {
  const at = Date.now() + 3_600_000;
  const onQueue = vi.fn(async () => true);
  render(
    <Composer
      {...props({ queue: { windows: [{ window: "five_hour", resetsAt: at }], onQueue } })}
    />,
  );
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "later" } });
  await userEvent.click(screen.getByRole("button", { name: en.queue.sendLater }));
  await userEvent.click(screen.getByRole("menuitem"));
  expect(onQueue).toHaveBeenCalledWith("later", "five_hour", at);
  expect(screen.getByRole("textbox")).toHaveValue("");
});

test("a reset already past is disabled", async () => {
  const p = props({
    queue: { windows: [{ window: "five_hour", resetsAt: Date.now() - 1000 }], onQueue: vi.fn() },
  });
  render(<Composer {...p} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "later" } });
  await userEvent.click(screen.getByRole("button", { name: en.queue.sendLater }));
  expect(screen.getByRole("menuitem")).toHaveAttribute("aria-disabled", "true");
});

test("@ lists project files; Enter inserts the path instead of sending", async () => {
  const files = vi.fn(async () => ["src/main.rs", "docs/readme.md"]);
  const p = props({ files });
  render(<Composer {...p} />);
  const box = screen.getByRole("textbox");
  await userEvent.type(box, "fix @mai");
  expect(await screen.findByRole("option", { name: "src/main.rs" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "docs/readme.md" })).not.toBeInTheDocument();
  await userEvent.type(box, "{Enter}");
  expect(box).toHaveValue("fix @src/main.rs ");
  expect(p.onSend).not.toHaveBeenCalled();
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(files).toHaveBeenCalledTimes(1);
});

test("/ lists the account's commands, marks skills, and arrows move the choice", async () => {
  const p = props({ commands: { names: ["recap", "sp:review"], skills: ["sp:review"] } });
  render(<Composer {...p} />);
  const box = screen.getByRole("textbox");
  await userEvent.type(box, "/");
  expect(screen.getByRole("option", { name: /sp:review/ })).toHaveTextContent(
    en.chat.mention.skill,
  );
  await userEvent.type(box, "{ArrowDown}{Tab}");
  expect(box).toHaveValue("/sp:review ");
});

test("/ without a command list says when commands appear; Esc closes the menu", async () => {
  render(<Composer {...props({ commands: null })} />);
  const box = screen.getByRole("textbox");
  await userEvent.type(box, "/");
  expect(screen.getByText(en.chat.mention.noCommands)).toBeInTheDocument();
  await userEvent.type(box, "{Escape}");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
});

test("while files load the menu says so, and Enter neither sends nor inserts", async () => {
  let done: (f: string[]) => void = () => {};
  const p = props({ files: () => new Promise((r) => (done = r)) });
  render(<Composer {...p} />);
  const box = screen.getByRole("textbox");
  await userEvent.type(box, "@ma");
  expect(screen.getByText(en.chat.mention.loading)).toBeInTheDocument();
  await userEvent.type(box, "{Enter}");
  expect(p.onSend).not.toHaveBeenCalled();
  expect(box).toHaveValue("@ma");
  done(["src/main.rs"]);
  expect(await screen.findByRole("option", { name: "src/main.rs" })).toBeInTheDocument();
});

test("moving the caret into an @ word without typing still loads the files", async () => {
  const files = vi.fn(async () => ["src/main.rs"]);
  render(<Composer {...props({ files, initialText: "see @ma later" })} />);
  const box = screen.getByRole("textbox") as HTMLTextAreaElement;
  // No menu until the box has focus.
  expect(screen.queryByText(en.chat.mention.files)).not.toBeInTheDocument();
  box.focus();
  box.setSelectionRange(7, 7);
  fireEvent.select(box);
  expect(await screen.findByRole("option", { name: "src/main.rs" })).toBeInTheDocument();
});

test("no / menu for accounts whose CLI doesn't report commands", async () => {
  render(<Composer {...props({ commands: undefined })} />);
  await userEvent.type(screen.getByRole("textbox"), "/");
  expect(screen.queryByText(en.chat.mention.commands)).not.toBeInTheDocument();
});

test("a file sent from the Files tab is added as @path, only to its own composer", async () => {
  const { mention } = await import("./mentions");
  render(<Composer {...props({ id: "s1" })} />);
  const box = screen.getByRole("textbox") as HTMLTextAreaElement;
  await userEvent.type(box, "look at");
  act(() => mention("s2", "other.ts"));
  expect(box.value).toBe("look at");
  act(() => mention("s1", "src/my file.ts"));
  expect(box.value).toBe('look at @"src/my file.ts" ');
});

test("text put in a composer from elsewhere is added to its box, focused, and never sent", async () => {
  const { fillComposer } = await import("./mentions");
  const onSend = vi.fn(async () => true);
  render(<Composer {...props({ id: "s1", onSend })} />);
  const box = screen.getByRole("textbox") as HTMLTextAreaElement;
  await userEvent.type(box, "Hi");
  box.blur();
  expect(fillComposer("s2", "no")).toBe(false);
  let received = false;
  act(() => {
    received = fillComposer("s1", "An answer.");
  });
  expect(received).toBe(true);
  expect(box.value).toBe("Hi\n\nAn answer.");
  expect(box).toHaveFocus();
  // Empty text only moves the focus.
  box.blur();
  act(() => void fillComposer("s1", ""));
  expect(box.value).toBe("Hi\n\nAn answer.");
  expect(box).toHaveFocus();
  expect(onSend).not.toHaveBeenCalled();
});

test("an OpenCode account offers its own models and modes, and only Standard effort", async () => {
  const opencode: Account = { ...account, client: "open_code" };
  const p = props({
    account: opencode,
    accounts: [opencode],
    cliOptions: { models: ["opencode/big-pickle", "opencode/beam-free"], modes: ["build", "plan"] },
  });
  render(<Composer {...p} />);
  await userEvent.click(screen.getByRole("button", { name: en.chat.options.defaultModel }));
  expect(screen.getByRole("menuitem", { name: /Effort/ })).toHaveTextContent(
    en.effort.levels.standard,
  );
  expect(screen.getByRole("menuitem", { name: "big-pickle" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("menuitem", { name: "beam-free" }));
  expect(p.onOptions).toHaveBeenCalledWith({ model: "opencode/beam-free" });
  await userEvent.click(screen.getByRole("button", { name: en.chat.options.build }));
  await userEvent.click(screen.getByRole("menuitem", { name: en.chat.options.plan }));
  expect(p.onOptions).toHaveBeenCalledWith({ permissionMode: "plan" });
  expect(screen.queryByRole("menuitem", { name: en.chat.options.acceptEdits })).toBeNull();
});

test("an OpenCode pill shows the default for a value OpenCode doesn't offer", () => {
  // A draft switched over from a Claude account keeps Claude's choices; OpenCode ignores them.
  const opencode: Account = { ...account, client: "open_code" };
  render(
    <Composer
      {...props({
        account: opencode,
        accounts: [opencode],
        options: { model: "opus", effort: null, permissionMode: "acceptEdits" },
        cliOptions: { models: ["opencode/big-pickle"], modes: ["build", "plan"] },
      })}
    />,
  );
  expect(screen.getByRole("button", { name: en.chat.options.defaultModel })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: en.chat.options.build })).toBeInTheDocument();
});

/** A file of `size` bytes whose contents start with `head`. */
const file = (name: string, type: string, size: number, head = "\x89PNG") =>
  new File([head, new Uint8Array(Math.max(0, size - head.length))], name, { type });

/** Pastes files into the composer's text box. */
const paste = (files: File[]) =>
  act(async () => {
    fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { files, getData: () => "" } });
  });

test("a pasted image becomes a chip that can be removed", async () => {
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  render(<Composer {...props()} />);
  await paste([file("shot.png", "image/png", 10)]);
  const remove = await screen.findByRole("button", { name: "Remove shot.png" });
  await userEvent.click(remove);
  expect(screen.queryByRole("button", { name: "Remove shot.png" })).toBeNull();
});

test("too big and unsupported files are refused with the reason", async () => {
  URL.createObjectURL = vi.fn(() => "blob:x");
  render(<Composer {...props()} />);
  await paste([file("big.png", "image/png", 6 * 1024 * 1024)]);
  expect(await screen.findByText("big.png is larger than 5 MB")).toBeInTheDocument();
  await paste([file("a.docx", "application/msword", 10, "PK")]);
  expect(await screen.findByText(en.chat.attach.type)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
});

test("sending passes the attachments and clears them; a failed send keeps them", async () => {
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  const onSend = vi.fn(async () => false);
  const pickFiles = vi.fn(async () => ["/home/u/notes.md"]);
  render(<Composer {...props({ onSend, pickFiles })} />);
  await userEvent.click(screen.getByRole("button", { name: en.chat.attach.button }));
  await paste([file("shot.png", "image/png", 10)]);
  await userEvent.type(screen.getByRole("textbox"), "look{Enter}");
  const sent = onSend.mock.calls[0] as unknown as [string, unknown[]];
  expect(sent[0]).toBe("look");
  expect(sent[1]).toEqual([{ path: "/home/u/notes.md" }, { path: "/staged/shot.png" }]);
  expect(screen.getByRole("button", { name: "Remove notes.md" })).toBeInTheDocument();
  onSend.mockResolvedValue(true);
  await userEvent.type(screen.getByRole("textbox"), "{Enter}");
  expect(screen.queryByRole("button", { name: "Remove notes.md" })).toBeNull();
});

test("files past the limit of 10 are refused with the reason", async () => {
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  render(<Composer {...props()} />);
  await paste(Array.from({ length: 8 }, (_, i) => file(`${i}.png`, "image/png", 10)));
  await paste(Array.from({ length: 4 }, (_, i) => file(`x${i}.png`, "image/png", 10)));
  expect(await screen.findByText(en.chat.attach.tooMany)).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: /^Remove/ })).toHaveLength(10);
});

test("attachments can be sent without text", async () => {
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  const p = props();
  render(<Composer {...p} />);
  await paste([file("shot.png", "image/png", 10)]);
  await userEvent.type(screen.getByRole("textbox"), "{Enter}");
  expect(p.onSend).toHaveBeenCalledWith("", [{ path: "/staged/shot.png" }]);
});

/** Drags the open effort slider from the middle to `fraction` of its width and releases it. */
function dragSlider(fraction: number) {
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 200, height: 20, right: 200, bottom: 20, x: 0, y: 0 }) as DOMRect;
  slider.setPointerCapture = () => {};
  slider.hasPointerCapture = () => false;
  slider.releasePointerCapture = () => {};
  const at = { pointerId: 1, button: 0, clientY: 10 };
  fireEvent.pointerDown(slider, { ...at, clientX: 100, buttons: 1 });
  fireEvent.pointerMove(slider, { ...at, clientX: 200 * fraction, buttons: 1 });
  fireEvent.pointerUp(slider, { ...at, clientX: 200 * fraction, buttons: 0 });
}

test("dragging the effort slider to a level saves it on release", async () => {
  const p = props({ options: { model: null, effort: "high", permissionMode: null } });
  render(<Composer {...p} />);
  await userEvent.click(screen.getByRole("button", { name: /High/ }));
  await userEvent.click(screen.getByRole("menuitem", { name: /Effort/ }));
  dragSlider(0);
  expect(p.onOptions).toHaveBeenCalledWith({ effort: "low" });
});

test("dragging the effort slider to Ultracode asks to make a team", async () => {
  const onUltracode = vi.fn();
  const p = props({ options: { model: null, effort: "high", permissionMode: null }, onUltracode });
  render(<Composer {...p} />);
  await userEvent.click(screen.getByRole("button", { name: /High/ }));
  await userEvent.click(screen.getByRole("menuitem", { name: /Effort/ }));
  dragSlider(1);
  expect(onUltracode).toHaveBeenCalled();
});

test("composer shows the new placeholder and a round send button", () => {
  render(<Composer {...props()} />);
  expect(screen.getByPlaceholderText("Ask anything. @ files, / commands")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: en.chat.send })).toHaveClass("rounded-full");
  expect(screen.queryByRole("button", { name: /mic|voice|micr/i })).toBeNull();
});

test.each([
  ["claude", "#d97757"],
  ["codex", "#7a9dff"],
  ["gemini", "#3186ff"],
] as const)("the effort slider's Ultracode glow takes the %s colour", async (client, color) => {
  render(
    <Composer
      {...props({ account: { ...account, client }, accounts: [{ ...account, client }] })}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Default/ }));
  await userEvent.click(screen.getByRole("menuitem", { name: /Effort/ }));
  const slider = document.querySelector<HTMLElement>('[data-slot="effort-slider"]');
  expect(slider?.style.getPropertyValue("--color-primary")).toBe(color);
});

test("the composer lines up with the centred message column", () => {
  const { container } = render(<Composer {...props()} />);
  expect(container.firstElementChild).toHaveClass("mx-auto", "max-w-[760px]");
});
