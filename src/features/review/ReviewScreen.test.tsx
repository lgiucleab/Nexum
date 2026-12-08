/** Tests for the Review screen: files, chunks, keep/undo, comments. */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import en from "../../i18n/en.json";
import type { ConflictFile, FileDiff } from "../../lib/api";
import { initialState, useApp } from "../../stores/app";
import { ReviewScreen } from "./ReviewScreen";

const diff: FileDiff = {
  path: "src/a.rs",
  binary: false,
  untracked: false,
  hunks: [
    {
      header: "@@ -1,2 +1,2 @@",
      kept: true,
      patch: "KEPT",
      lines: [{ kind: " ", old: 1, new: 1, text: "use x;" }],
    },
    {
      header: "@@ -9,2 +9,2 @@",
      kept: false,
      patch: "OPEN",
      lines: [
        { kind: "-", old: 9, new: null, text: "old();" },
        { kind: "+", old: null, new: 9, text: "new();" },
      ],
    },
  ],
};

const actions = {
  reviewChunk: vi.fn(async () => {}),
  reviewWholeFile: vi.fn(async () => {}),
  selectReviewFile: vi.fn(async () => {}),
  addComment: vi.fn(),
  sendComments: vi.fn(async () => {}),
};

beforeEach(() => {
  vi.clearAllMocks();
  useApp.setState({
    ...initialState,
    ...actions,
    screen: "review",
    review: { target: { projectId: "p1" }, path: "src/a.rs", diff, conflict: null },
    git: {
      "p:p1": {
        branch: "main",
        upstream: null,
        ahead: 0,
        behind: 0,
        hasCommits: true,
        merging: null,
        files: [
          { path: "src/a.rs", code: "M", staged: true, unstaged: true },
          { path: "src/done.rs", code: "M", staged: true, unstaged: false },
        ],
      },
    },
  });
});

test("lists the files, marks a fully kept one, and shows the chunks", () => {
  render(<ReviewScreen />);
  expect(
    within(screen.getByText("done.rs").closest("button")!).getByLabelText(en.review.kept),
  ).toBeInTheDocument();
  expect(screen.getByText("new();")).toBeInTheDocument();
  expect(screen.getByText(en.review.kept)).toBeInTheDocument();
  expect(screen.getByText("1 chunk left")).toBeInTheDocument();
});

test("Keep stages a chunk; Undo asks first, then reverts it", async () => {
  render(<ReviewScreen />);
  await userEvent.click(screen.getByRole("button", { name: en.review.keep }));
  expect(actions.reviewChunk).toHaveBeenCalledWith("OPEN", "keep");
  await userEvent.click(screen.getByRole("button", { name: en.review.undo }));
  expect(actions.reviewChunk).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button", { name: en.review.undoConfirm }));
  expect(actions.reviewChunk).toHaveBeenCalledWith("OPEN", "undo");
});

test("a line number opens a comment box that adds the comment with its code", async () => {
  render(<ReviewScreen />);
  // Line 9 is both the removed and the added line; the added one comes second.
  await userEvent.click(screen.getAllByRole("button", { name: "Comment on line 9" })[1]);
  await userEvent.type(screen.getByPlaceholderText(en.review.commentPlaceholder), "Rename it");
  await userEvent.click(screen.getByRole("button", { name: en.review.addComment }));
  expect(actions.addComment).toHaveBeenCalledWith({
    path: "src/a.rs",
    line: 9,
    code: "new();",
    text: "Rename it",
  });
});

test("a failed action shows git's error on the screen", () => {
  useApp.setState({
    gitOutput: { "p:p1": { code: "git.failed", message: "error: patch does not apply" } },
  });
  render(<ReviewScreen />);
  expect(screen.getByText("error: patch does not apply")).toBeInTheDocument();
});

test("chunk buttons are disabled while an action runs", async () => {
  let finish = () => {};
  actions.reviewChunk.mockImplementationOnce(() => new Promise<void>((r) => (finish = r)));
  render(<ReviewScreen />);
  await userEvent.click(screen.getByRole("button", { name: en.review.keep }));
  expect(screen.getByRole("button", { name: en.review.keep })).toBeDisabled();
  finish();
  await screen.findByRole("button", { name: en.review.keep, hidden: false });
  await vi.waitFor(() =>
    expect(screen.getByRole("button", { name: en.review.keep })).toBeEnabled(),
  );
});

/** The project folder mid-merge: a.txt conflicted, b.txt merged cleanly. */
const midMerge = (conflict: ConflictFile) => {
  const resolveConflict = vi.fn(async () => {});
  const endMerge = vi.fn(async () => {});
  useApp.setState({
    resolveConflict,
    endMerge,
    review: { target: { projectId: "p1" }, path: "a.txt", diff: null, conflict },
    git: {
      "p:p1": {
        branch: "main",
        upstream: null,
        ahead: 0,
        behind: 0,
        hasCommits: true,
        merging: "nexum/x",
        files: [
          { path: "b.txt", code: "A", staged: true, unstaged: false },
          { path: "a.txt", code: "U", staged: true, unstaged: true },
        ],
      },
    },
  });
  return { resolveConflict, endMerge };
};

test("a conflict shows both sides and the base, and a side resolves it", async () => {
  const { resolveConflict } = midMerge({
    path: "a.txt",
    segments: [
      { kind: "text", lines: ["a"] },
      { kind: "conflict", ours: ["mine"], base: ["old"], theirs: ["yours"] },
    ],
  });
  render(<ReviewScreen />);
  expect(screen.getByText("Merging nexum/x into main")).toBeInTheDocument();
  expect(screen.getByText("mine")).toBeInTheDocument();
  expect(screen.getByText("old")).toBeInTheDocument();
  expect(screen.getByText("yours")).toBeInTheDocument();
  // Conflicted files come first in the list.
  const names = screen.getAllByRole("button", { name: /\.txt/ }).map((b) => b.textContent);
  expect(names[0]).toContain("a.txt");
  await userEvent.click(screen.getByRole("button", { name: "Use nexum/x" }));
  expect(resolveConflict).toHaveBeenCalledWith(0, "theirs");
  // Finish waits until no file is conflicted.
  expect(screen.getByRole("button", { name: "Finish merge" })).toBeDisabled();
});

test("a file without markers resolves whole", async () => {
  const { resolveConflict } = midMerge({ path: "a.txt", segments: [] });
  render(<ReviewScreen />);
  await userEvent.click(screen.getByRole("button", { name: "Use main" }));
  expect(resolveConflict).toHaveBeenCalledWith(null, "ours");
});

test("a conflicted file can be marked resolved as it is", async () => {
  midMerge({ path: "a.txt", segments: [] });
  const markResolved = vi.fn(async () => {});
  useApp.setState({ markResolved });
  render(<ReviewScreen />);
  await userEvent.click(screen.getByRole("button", { name: "Mark resolved" }));
  expect(markResolved).toHaveBeenCalled();
});
