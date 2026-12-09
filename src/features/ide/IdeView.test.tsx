/** Tests for the IDE view: open a file, edit and save, the agent's changes, the preview address. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";
import type { Session } from "../../lib/api";

const disk: Record<string, string> = {};
const calls: Record<string, unknown[][]> = {};
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<object>()),
  gitFiles: async () => Object.keys(disk),
  readProjectFile: async (_t: unknown, path: string) => disk[path],
  createProjectFile: async (_t: unknown, path: string, folder: boolean) => {
    (calls.create ??= []).push([path, folder]);
    if (!folder) disk[path] = "";
  },
  renameProjectFile: async (_t: unknown, from: string, to: string) => {
    (calls.rename ??= []).push([from, to]);
    disk[to] = disk[from];
    delete disk[from];
  },
  trashProjectFile: async (_t: unknown, path: string) => {
    (calls.trash ??= []).push([path]);
    delete disk[path];
  },
  searchProject: async (_t: unknown, query: string) =>
    Object.entries(disk).flatMap(([path, text]) =>
      text
        .split("\n")
        .map((line, i) => ({ path, line: i + 1, text: line }))
        .filter((m) => m.text.toLowerCase().includes(query.toLowerCase())),
    ),
  writeProjectFile: async (...args: unknown[]) => {
    (calls.write ??= []).push(args);
    disk[args[1] as string] = args[2] as string;
  },
}));
let output: ((text: string) => void) | null = null;
vi.mock("../terminals/registry", () => ({
  terminals: {
    subscribe: () => () => {},
    isRunning: () => false,
    start: async () => {},
    attach: () => {},
    detach: () => {},
    watch: (_key: string, fn: (text: string) => void) => {
      output = fn;
      return () => {};
    },
  },
}));
const EDITOR = "editor";
vi.mock("./CodeEditor", () => ({
  CodeEditor: (p: {
    text: string;
    goto?: { line: number };
    onChange: (t: string) => void;
    onSave: () => void;
  }) => (
    <textarea
      aria-label={EDITOR}
      data-line={p.goto?.line}
      value={p.text}
      onChange={(e) => p.onChange(e.target.value)}
      onKeyDown={(e) => e.key === "s" && p.onSave()}
    />
  ),
}));
const { useApp, initialState } = await import("../../stores/app");
const { useIde } = await import("./store");
const { IdeView } = await import("./IdeView");

const session = { id: "s1", projectId: "p1", accountId: "a1", title: "t" } as Session;
const status = (n: number) => ({
  branch: "main",
  upstream: null,
  ahead: 0,
  behind: 0,
  hasCommits: true,
  merging: null,
  files: Array.from({ length: n }, (_, i) => ({
    path: `x${i}`,
    code: " M",
    staged: false,
    unstaged: true,
  })),
});

beforeEach(() => {
  for (const k of Object.keys(disk)) delete disk[k];
  for (const k of Object.keys(calls)) delete calls[k];
  disk["a.ts"] = "let a = 1;";
  useIde.setState({ tabs: {}, url: {}, typed: {} });
  useApp.setState({ ...initialState, sessions: { p1: [session] }, git: { "s:s1": status(0) } });
});

test("a file click opens it in a tab; an edit is unsaved until ⌘S", async () => {
  render(<IdeView session={session} />);
  fireEvent.click(await screen.findByRole("button", { name: "a.ts" }));
  const editor = (await screen.findByLabelText("editor")) as HTMLTextAreaElement;
  expect(editor.value).toBe("let a = 1;");
  fireEvent.change(editor, { target: { value: "let a = 2;" } });
  expect(screen.getByLabelText(en.ide.unsaved)).toBeInTheDocument();
  fireEvent.keyDown(editor, { key: "s" });
  await vi.waitFor(() =>
    expect(calls.write).toEqual([[{ sessionId: "s1" }, "a.ts", "let a = 2;"]]),
  );
  await vi.waitFor(() => expect(screen.queryByLabelText(en.ide.unsaved)).toBeNull());
});

test("the agent's change to a file with unsaved edits asks which to keep", async () => {
  render(<IdeView session={session} />);
  fireEvent.click(await screen.findByRole("button", { name: "a.ts" }));
  const editor = (await screen.findByLabelText("editor")) as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: "mine" } });
  disk["a.ts"] = "theirs";
  act(() => useApp.setState({ git: { "s:s1": status(1) } }));
  fireEvent.click(await screen.findByRole("button", { name: en.ide.loadTheirs }));
  expect(editor.value).toBe("theirs");
  expect(screen.queryByLabelText(en.ide.unsaved)).toBeNull();
});

test("a running turn waiting for permission says so, since its card is in the chat", () => {
  useApp.setState({
    events: {
      s1: [{ at: 0, event: { type: "permission_request", id: "r1", tool: "Bash", input: {} } }],
    },
  });
  render(<IdeView session={session} />);
  expect(screen.getByText(en.ide.waiting.replace("{{tool}}", "Bash"))).toBeInTheDocument();
});

test("the view refreshes its own git state, so the agent's changes arrive", () => {
  const refreshed: unknown[] = [];
  useApp.setState({ refreshGit: async (t) => void refreshed.push(t) });
  render(<IdeView session={session} />);
  expect(refreshed).toEqual([{ sessionId: "s1" }]);
});

test("an address split across output chunks is read whole; a typed one is kept", async () => {
  render(<IdeView session={session} />);
  act(() => output?.("  Local: http://localhost:51"));
  act(() => output?.("73/\n"));
  fireEvent.click(screen.getByRole("tab", { name: en.ide.preview }));
  const box = screen.getByLabelText(en.ide.url);
  expect(box).toHaveValue("http://localhost:5173/");
  fireEvent.change(box, { target: { value: "http://localhost:8080/" } });
  fireEvent.blur(box);
  act(() => output?.("curl http://localhost:3000/api\n"));
  expect(screen.getByLabelText(en.ide.url)).toHaveValue("http://localhost:8080/");
});

test("the first localhost address the terminal prints fills the preview", async () => {
  render(<IdeView session={session} />);
  act(() => output?.("  ➜  Local:   http://localhost:5173/\n"));
  fireEvent.click(screen.getByRole("tab", { name: en.ide.preview }));
  expect(screen.getByLabelText(en.ide.url)).toHaveValue("http://localhost:5173/");
  expect(screen.getByTitle(en.ide.preview)).toHaveAttribute("src", "http://localhost:5173/");
});

/** Opens the actions menu of the tree row `name` with a right-click. */
const menuFor = async (name: string) =>
  fireEvent.contextMenu(await screen.findByRole("button", { name }));

test("New file asks for a name in the tree, creates it and opens it", async () => {
  render(<IdeView session={session} />);
  fireEvent.pointerDown(await screen.findByRole("button", { name: en.ide.new }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: en.ide.newFile }));
  const box = screen.getByRole("textbox", { name: en.ide.name });
  // The menu hands focus back as it closes: the box must end up with it.
  await waitFor(() => expect(box).toHaveFocus());
  fireEvent.change(box, { target: { value: "src/b.ts" } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(await screen.findByRole("tab", { name: "b.ts" })).toBeInTheDocument();
  expect(calls.create).toEqual([["src/b.ts", false]]);
});

test("Rename from the right-click menu renames the file and its open tab", async () => {
  render(<IdeView session={session} />);
  fireEvent.click(await screen.findByRole("button", { name: "a.ts" }));
  await screen.findByRole("tab", { name: "a.ts" });
  await menuFor("a.ts");
  fireEvent.click(await screen.findByRole("menuitem", { name: en.ide.rename }));
  const box = screen.getByRole("textbox", { name: en.ide.name });
  expect(box).toHaveValue("a.ts");
  fireEvent.change(box, { target: { value: "c.ts" } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(await screen.findByRole("tab", { name: "c.ts" })).toBeInTheDocument();
  expect(calls.rename).toEqual([["a.ts", "c.ts"]]);
});

test("Move to Trash asks first, then trashes the file and closes its tab", async () => {
  render(<IdeView session={session} />);
  fireEvent.click(await screen.findByRole("button", { name: "a.ts" }));
  await screen.findByRole("tab", { name: "a.ts" });
  await menuFor("a.ts");
  fireEvent.click(await screen.findByRole("menuitem", { name: en.ide.trash }));
  expect(calls.trash).toBeUndefined();
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(en.ide.trashTitle.replace("{{name}}", "a.ts"));
  fireEvent.click(screen.getByRole("button", { name: en.ide.trash }));
  await act(async () => {});
  expect(calls.trash).toEqual([["a.ts"]]);
  expect(screen.queryByRole("tab", { name: "a.ts" })).toBeNull();
});

test("Search finds lines across files; a click opens the file at that line", async () => {
  disk["b.ts"] = "x\nlet b = 2;";
  render(<IdeView session={session} />);
  fireEvent.click(screen.getByRole("tab", { name: en.ide.search }));
  fireEvent.change(screen.getByRole("searchbox", { name: en.ide.search }), {
    target: { value: "LET" },
  });
  const hit = await screen.findByRole("button", { name: /let b = 2;/ });
  expect(screen.getByRole("button", { name: /let a = 1;/ })).toBeInTheDocument();
  expect(screen.getByText("2 matches in 2 files")).toBeInTheDocument();
  fireEvent.click(hit);
  expect(await screen.findByRole("tab", { name: "b.ts" })).toBeInTheDocument();
  expect(screen.getByLabelText("editor")).toHaveAttribute("data-line", "2");
});

test("the dock's height changes with the arrow keys on its bar and is remembered", async () => {
  localStorage.removeItem("nexum.ide.dock");
  render(<IdeView session={session} />);
  const bar = screen.getByRole("separator", { name: en.ide.resize });
  expect(bar).toHaveAttribute("aria-valuenow", "220");
  fireEvent.keyDown(bar, { key: "ArrowUp" });
  expect(bar).toHaveAttribute("aria-valuenow", "240");
  expect(localStorage.getItem("nexum.ide.dock")).toBe("240");
});

test("Rename from the filtered list starts from the file's name, not its path", async () => {
  disk["src/a.ts"] = "";
  render(<IdeView session={session} />);
  fireEvent.change(await screen.findByPlaceholderText(en.changes.filterFiles), {
    target: { value: "src/a" },
  });
  await menuFor("src/a.ts");
  fireEvent.click(await screen.findByRole("menuitem", { name: en.ide.rename }));
  const box = screen.getByRole("textbox", { name: en.ide.name });
  expect(box).toHaveValue("a.ts");
  fireEvent.change(box, { target: { value: "b.ts" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await act(async () => {});
  expect(calls.rename).toEqual([["src/a.ts", "src/b.ts"]]);
});

test("an empty folder made in the tree goes away when it is trashed", async () => {
  render(<IdeView session={session} />);
  fireEvent.pointerDown(await screen.findByRole("button", { name: en.ide.new }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: en.ide.newFolder }));
  const box = screen.getByRole("textbox", { name: en.ide.name });
  fireEvent.change(box, { target: { value: "lib" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await menuFor("lib");
  fireEvent.click(await screen.findByRole("menuitem", { name: en.ide.trash }));
  fireEvent.click(await screen.findByRole("button", { name: en.ide.trash }));
  await act(async () => {});
  expect(calls.trash).toEqual([["lib"]]);
  expect(screen.queryByRole("button", { name: "lib" })).toBeNull();
});

test("the empty editor names only this computer's save shortcut", () => {
  render(<IdeView session={session} />);
  // jsdom isn't a Mac: Ctrl+S, without ⌘S.
  expect(screen.getByText("Pick a file to open it. Ctrl+S saves.")).toBeInTheDocument();
});
