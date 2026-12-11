/**
 * Guards the redesign's theme tokens: no code may still use a pre-redesign
 * colour name, and the stylesheet must carry the violet accent.
 */
/// <reference types="node" />
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";

/** Vitest blanks CSS imports, so the stylesheet is read directly (tests run from the repo root). */
const css = readFileSync("src/index.css", "utf8");

/** Every ts/tsx file's text by path, test files excluded; the stylesheet is added below. */
const sources = import.meta.glob(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const OLD_UTILITY =
  /\b(?:bg|text|border|ring|outline|fill|stroke|from|to|divide|placeholder|decoration|accent|shadow)-(?:panel2?|line2?|amber(?:-bg)?|on-amber|dim|ink)\b/;
// `bg-bg` and `text-text` are the old background and text colours.
const OLD_PLAIN = /\b(?:bg-bg|text-text|text-bg|border-bg|ring-text)\b/;
const OLD_VAR = /--color-(?:bg|panel2?|line2?|text|dim|amber(?:-bg)?|on-amber|ink)\b/;

test("no old theme token remains", () => {
  const hits: string[] = [];
  for (const [file, text] of Object.entries({ ...sources, "/src/index.css": css })) {
    for (const re of [OLD_UTILITY, OLD_PLAIN, OLD_VAR]) {
      const m = re.exec(text);
      if (m) hits.push(`${file}: ${m[0]}`);
    }
  }
  expect(hits).toEqual([]);
});

test("accent is lumesec violet", () => {
  const light = css.slice(css.indexOf(':root[data-theme="light"]'));
  const dark = css.slice(0, css.indexOf(':root[data-theme="light"]'));
  expect(dark).toContain("--color-primary: #8654fb");
  expect(dark).toContain("--color-background: #08090a");
  expect(light).toContain("#6219f3");
  expect(light).toContain("#f7f8f8");
});
