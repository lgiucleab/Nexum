/** Tests for even-paced streaming. */
import { expect, test } from "vitest";
import { nextShown, rehypeWords } from "./smoothText";

test("reveals whole words, at least a few characters a frame", () => {
  const text = "Fixed the redirect after sign-in";
  expect(nextShown(text, 0)).toBe(5); // "Fixed"
  expect(text.slice(0, nextShown(text, 5))).toBe("Fixed the");
  expect(nextShown(text, text.length)).toBe(text.length);
});

test("catches up faster when far behind", () => {
  const long = "word ".repeat(200);
  expect(nextShown(long, 0)).toBeGreaterThan(90);
});

test("wraps words in fading spans but leaves code alone", () => {
  const tree = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "p",
        children: [
          { type: "text", value: "use it " },
          { type: "element", tagName: "code", children: [{ type: "text", value: "a b" }] },
        ],
      },
    ],
  };
  rehypeWords()(tree);
  const p = tree.children[0].children;
  expect(p.map((n) => (n.type === "text" ? n.value : n.tagName))).toEqual([
    "span",
    " ",
    "span",
    " ",
    "code",
  ]);
  expect((p[4] as { children: unknown[] }).children).toEqual([{ type: "text", value: "a b" }]);
});
