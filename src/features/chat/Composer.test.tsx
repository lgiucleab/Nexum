/** Tests for the message composer. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import en from "../../i18n/en.json";
import type { Account } from "../../lib/api";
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
  ...extra,
});

test("composer sends on Enter and keeps Shift+Enter as newline", async () => {
  const p = props();
  render(<Composer {...p} />);
  const box = screen.getByRole("textbox");
  await userEvent.type(box, "line one{Shift>}{Enter}{/Shift}line two");
  expect(p.onSend).not.toHaveBeenCalled();
  await userEvent.type(box, "{Enter}");
  expect(p.onSend).toHaveBeenCalledWith("line one\nline two");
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

test("context use is shown as a percentage", () => {
  render(<Composer {...props({ context: 0.22 })} />);
  expect(screen.getByText("22% context")).toBeInTheDocument();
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

test("an OpenCode account offers its own models and modes, and no effort", async () => {
  const opencode: Account = { ...account, client: "open_code" };
  const p = props({
    account: opencode,
    accounts: [opencode],
    cliOptions: { models: ["opencode/big-pickle", "opencode/beam-free"], modes: ["build", "plan"] },
  });
  render(<Composer {...p} />);
  expect(screen.queryByRole("button", { name: en.chat.options.defaultEffort })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: en.chat.options.defaultModel }));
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
