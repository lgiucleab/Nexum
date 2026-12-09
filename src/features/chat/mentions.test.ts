/** Tests for the composer's `@` and `/` helpers: finding the token, ranking, inserting. */
import { expect, test } from "vitest";
import { activeToken, insertPick, rank } from "./mentions";

test("an @ at the start of a word opens files; a / only at the very start opens commands", () => {
  expect(activeToken("look at @src/ma", 15)).toEqual({ kind: "@", query: "src/ma", start: 8 });
  expect(activeToken("@", 1)).toEqual({ kind: "@", query: "", start: 0 });
  expect(activeToken("/rev", 4)).toEqual({ kind: "/", query: "rev", start: 0 });
  // Mid-word @ (an email) and a / that isn't first are plain text.
  expect(activeToken("me@host", 7)).toBeNull();
  expect(activeToken("a/b", 3)).toBeNull();
  expect(activeToken("x /rev", 6)).toBeNull();
  // A space after the token ends it.
  expect(activeToken("@a.ts now", 9)).toBeNull();
  // Only the text before the caret counts.
  expect(activeToken("@ab cd", 2)).toEqual({ kind: "@", query: "a", start: 0 });
});

test("ranks name matches before folder matches and drops non-matches", () => {
  const files = ["src/review/Screen.tsx", "docs/review.md", "src/a.ts", "rev/x.ts"];
  expect(rank(files, "rev")).toEqual(["docs/review.md", "src/review/Screen.tsx", "rev/x.ts"]);
  expect(rank(files, "SCR")).toEqual(["src/review/Screen.tsx"]);
  // Letters in order, not together.
  expect(rank(files, "sats")).toEqual(["src/a.ts"]);
  expect(rank(files, "")).toEqual(files);
  expect(
    rank(
      Array.from({ length: 80 }, (_, i) => `f${i}`),
      "",
    ),
  ).toHaveLength(50);
});

test("inserting replaces the token, adds a space, and quotes paths with spaces", () => {
  const tok = { kind: "@" as const, query: "ma", start: 4 };
  expect(insertPick("see @ma please", 7, tok, "src/main.rs")).toEqual({
    text: "see @src/main.rs  please",
    caret: 17,
  });
  expect(insertPick("@a", 2, { kind: "@", query: "a", start: 0 }, "my notes.md")).toEqual({
    text: '@"my notes.md" ',
    caret: 15,
  });
  expect(insertPick("/re", 3, { kind: "/", query: "re", start: 0 }, "recap")).toEqual({
    text: "/recap ",
    caret: 7,
  });
});
