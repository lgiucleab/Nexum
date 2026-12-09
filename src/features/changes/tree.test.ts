/** Tests for the Files tab's tree and status helpers. */
import { expect, test } from "vitest";
import { buildTree, statusLetter } from "./tree";

test("folders come first, each level sorted by name", () => {
  const tree = buildTree(["src/b.ts", "README.md", "src/a/x.ts", "a.json"]);
  expect(tree.map((n) => n.name)).toEqual(["src", "a.json", "README.md"]);
  const src = tree[0];
  expect(src.path).toBe("src");
  expect(src.children?.map((n) => [n.name, n.path])).toEqual([
    ["a", "src/a"],
    ["b.ts", "src/b.ts"],
  ]);
  expect(src.children?.[0].children?.[0].path).toBe("src/a/x.ts");
});

test("git status codes become one letter", () => {
  expect(statusLetter(" M")).toBe("M");
  expect(statusLetter("A ")).toBe("A");
  expect(statusLetter("??")).toBe("U");
  expect(statusLetter("UU")).toBe("U");
  expect(statusLetter(" D")).toBe("D");
});

test("empty folders the user just made show as folders", () => {
  const tree = buildTree(["src/a.ts"], ["lib", "src/new"]);
  expect(tree.map((n) => [n.name, !!n.children])).toEqual([
    ["lib", true],
    ["src", true],
  ]);
  expect(tree[1].children?.map((n) => n.name)).toEqual(["new", "a.ts"]);
});
