/**
 * Safety check for the bundled logo SVGs: they are inlined or loaded as images,
 * so none may carry scripts, event handlers or external links.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const DIR = __dirname;

test("logo files are safe", () => {
  const files = [
    ...readdirSync(DIR).filter((f) => f.endsWith(".svg")),
    ...readdirSync(join(DIR, "providers")).map((f) => join("providers", f)),
  ];
  expect(files.length).toBeGreaterThanOrEqual(21);
  for (const f of files) {
    expect(readFileSync(join(DIR, f), "utf8"), f).not.toMatch(/<script|\son\w+=|href="https?:/i);
  }
});
