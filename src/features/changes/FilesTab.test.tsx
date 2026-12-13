/** Tests for the Files tab: tree, git letters, filter, preview, @ into the composer, open. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";
import type { Session } from "../../lib/api";

const calls: Record<string, unknown[][]> = {};
let files: string[] | null = [];
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<object>()),
  gitFiles: async () => files,
  openProjectFile: async (...args: unknown[]) => void (calls.open ??= []).push(args),
}));
vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState, activeTab } = await import("../../stores/app");
const { FilesTab } = await import("./FilesTab");

const session = { id: "s1", projectId: "p1", accountId: "a1", title: "t" } as Session;

beforeEach(() => {
  for (const k of Object.keys(calls)) delete calls[k];
  files = ["src/a.ts", "src/b.ts", "README.md"];
  useApp.setState({
    ...initialState,
    activeProject: "p1",
    sessions: { p1: [session] },
    layouts: {
      p1: { kind: "single", focus: 0, panes: [{ kind: "session", id: "s1", view: "chat" }] },
    },
    git: {
      "s:s1": {
        branch: "main",
        upstream: null,
        ahead: 0,
        behind: 0,
        hasCommits: true,
        merging: null,
        files: [{ path: "src/a.ts", code: " M", staged: false, unstaged: true }],
      },
    },
  });
});

test("shows the tree with git letters; folders open on click", async () => {
  render(<FilesTab />);
  fireEvent.click(await screen.findByRole("button", { name: "src" }));
  expect(screen.getByRole("button", { name: /^a\.ts/ })).toHaveTextContent("M");
  expect(screen.getByText("3 files")).toBeInTheDocument();
});

test("a file click opens its preview in the panel, the work screen stays", async () => {
  render(<FilesTab />);
  fireEvent.click(await screen.findByRole("button", { name: "README.md" }));
  expect(activeTab(useApp.getState())).toMatchObject({
    kind: "preview",
    target: { sessionId: "s1" },
    path: "README.md",
  });
  expect(useApp.getState().screen).toBe("work");
});

test("@ adds the path to the focused composer; ↗ opens it", async () => {
  const got: unknown[] = [];
  const listen = (e: Event) => {
    const d = (e as CustomEvent).detail;
    got.push({ id: d.id, path: d.path });
    d.received = true;
  };
  window.addEventListener("nexum:mention", listen);
  render(<FilesTab />);
  fireEvent.click(await screen.findByRole("button", { name: `${en.changes.mention} README.md` }));
  expect(got).toEqual([{ id: "s1", path: "README.md" }]);
  expect(screen.queryByText(en.changes.noComposer)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: `${en.changes.openFile} README.md` }));
  await vi.waitFor(() => expect(calls.open).toEqual([[{ sessionId: "s1" }, "README.md"]]));
  window.removeEventListener("nexum:mention", listen);
});

test("the filter lists matching files flat", async () => {
  render(<FilesTab />);
  await screen.findByRole("button", { name: "src" });
  fireEvent.change(screen.getByPlaceholderText(en.changes.filterFiles), {
    target: { value: "b.ts" },
  });
  expect(screen.getByRole("button", { name: "src/b.ts" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "src" })).toBeNull();
});

test("a folder that isn't a git repository says so", async () => {
  files = null;
  render(<FilesTab />);
  expect(await screen.findByText(en.changes.filesNotRepo)).toBeInTheDocument();
});

test("@ with no chat composer showing says so", async () => {
  render(<FilesTab />);
  fireEvent.click(await screen.findByRole("button", { name: `${en.changes.mention} README.md` }));
  expect(screen.getByText(en.changes.noComposer)).toBeInTheDocument();
});
