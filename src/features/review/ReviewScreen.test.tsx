/** Tests for the Review screen: files, chunks, keep/undo, comments. */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import en from "../../i18n/en.json";
import type { FileDiff } from "../../lib/api";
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
    review: { target: { projectId: "p1" }, path: "src/a.rs", diff },
    git: {
      "p:p1": {
        branch: "main",
        upstream: null,
        ahead: 0,
        behind: 0,
        hasCommits: true,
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
