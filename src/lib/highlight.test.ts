/**
 * Tests for the file preview's syntax colouring (Shiki).
 */
import { expect, test } from "vitest";
import { highlight, langFor } from "./highlight";

test("picks the language from the extension or the file name", () => {
  expect(langFor("src/App.tsx")).toBe("tsx");
  expect(langFor("Cargo.TOML")).toBe("toml");
  expect(langFor("deploy/Dockerfile")).toBe("docker");
  expect(langFor("notes.unknownext")).toBeNull();
});

test("colours a TypeScript file with light and dark colours per token", async () => {
  const lines = await highlight("const a = 1;\nexport {};", "x.ts");
  expect(lines).toHaveLength(2);
  const keyword = lines!.flat().find((t) => t.content.trim() === "const");
  expect(keyword?.htmlStyle?.["--shiki-dark"]).toMatch(/^#/);
  expect(keyword?.htmlStyle?.["--shiki-light"]).toMatch(/^#/);
});

test("a file with no known language is left plain", async () => {
  expect(await highlight("hello", "notes.unknownext")).toBeNull();
});
