/** Tests for the right panel's file preview: diff, text with line numbers, error, back. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";
import type { FileDiff } from "../../lib/api";

let read: (path: string) => Promise<string> = async () => "";
let diff: (path: string) => Promise<FileDiff> = async () => {
  throw new Error("no diff");
};
const opened: unknown[][] = [];
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<object>()),
  filesRead: (_t: unknown, path: string) => read(path),
  reviewDiff: (_t: unknown, path: string) => diff(path),
  listEditors: async () => [{ id: "cursor", name: "Cursor" }],
  openInEditor: async (...args: unknown[]) => void opened.push(args),
}));
vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState } = await import("../../stores/app");
const { FilePreview } = await import("./FilePreview");

const target = { projectId: "p1" };

beforeEach(() => {
  opened.length = 0;
  useApp.setState({
    ...initialState,
    activeProject: "p1",
    rightTab: "files",
    preview: { target, path: "src/a.ts" },
    git: {
      "p:p1": {
        branch: "main",
        upstream: null,
        ahead: 0,
        behind: 0,
        hasCommits: true,
        merging: null,
        files: [{ path: "src/changed.ts", code: "M", staged: false, unstaged: true }],
      },
    },
  });
});

test("a file without changes shows its text with line numbers", async () => {
  read = async () => "one\ntwo\n";
  render(<FilePreview target={target} path="src/a.ts" />);
  expect(screen.getByText("src/a.ts")).toBeInTheDocument();
  expect(await screen.findByText("two")).toBeInTheDocument();
  expect(screen.getByText("2")).toBeInTheDocument();
});

test("a changed file shows its diff", async () => {
  diff = async (path) => ({
    path,
    binary: false,
    untracked: false,
    hunks: [
      {
        header: "@@ -1 +1 @@",
        kept: false,
        patch: "",
        lines: [
          { kind: "-", old: 1, new: null, text: "old line" },
          { kind: "+", old: null, new: 1, text: "new line" },
        ],
      },
    ],
  });
  render(<FilePreview target={target} path="src/changed.ts" />);
  expect(await screen.findByText("+new line")).toBeInTheDocument();
  expect(screen.getByText("-old line")).toBeInTheDocument();
});

test("a file that can't be read says so and still offers the editor on that file", async () => {
  read = async () => Promise.reject({ code: "file.no_preview", message: "binary" });
  render(<FilePreview target={target} path="src/a.ts" />);
  expect(await screen.findByText(en.changes.noPreview)).toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "Open in Cursor" }));
  expect(opened).toEqual([[target, "cursor", "src/a.ts"]]);
});

test("back closes the preview and keeps the item it came from", () => {
  render(<FilePreview target={target} path="src/a.ts" />);
  fireEvent.click(screen.getByRole("button", { name: en.changes.back }));
  expect(useApp.getState().preview).toBeNull();
  expect(useApp.getState().rightTab).toBe("files");
});
