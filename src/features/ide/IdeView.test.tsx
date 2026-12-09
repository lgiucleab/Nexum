/** Tests for the IDE view: open a file, edit and save, the agent's changes, the preview address. */
import { act, fireEvent, render, screen } from "@testing-library/react";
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
  CodeEditor: (p: { text: string; onChange: (t: string) => void; onSave: () => void }) => (
    <textarea
      aria-label={EDITOR}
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
