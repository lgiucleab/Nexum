/**
 * Guards the theme tokens: no code may still use a pre-redesign colour name,
 * the stylesheet carries Claude's warm neutrals on HeroUI's tokens (monochrome primary, Clay
 * accent), every listed text pair meets WCAG AA, and no serif is left.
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

// `panel` is a current token again (sidebar and composer), so only `panel2` stays banned.
const OLD_UTILITY =
  /\b(?:bg|text|border|ring|outline|fill|stroke|from|to|divide|placeholder|decoration|accent|shadow)-(?:panel2|line2?|amber(?:-bg)?|on-amber|dim|ink)\b/;
// `bg-bg` and `text-text` are the old background and text colours.
const OLD_PLAIN = /\b(?:bg-bg|text-text|text-bg|border-bg|ring-text)\b/;
const OLD_VAR = /--color-(?:bg|panel2|line2?|text|dim|amber(?:-bg)?|on-amber|ink)\b/;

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

/** Every custom property declared in the blocks whose selector is exactly `selector`. */
function blocks(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    // The selector is what follows the last comment or statement before the brace.
    const sel = m[1]
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split(";")
      .pop()!
      .trim();
    if (sel !== selector) continue;
    for (const d of m[2].matchAll(/--([\w-]+):\s*([^;]+);/g)) out[d[1]] = d[2].trim();
  }
  return out;
}

const darkDecl = {
  ...blocks("@theme"),
  ...blocks(":root"),
  ...blocks(':root,\n:root[data-theme="dark"]'),
};
// The light theme overrides only some values; the rest are the dark ones.
const lightDecl = { ...darkDecl, ...blocks(':root[data-theme="light"]') };

/** A token's value (`name` with or without its `color-` prefix) with `var()` references followed. */
function resolve(decl: Record<string, string>, name: string, raw = false): string {
  // A `var(--x)` reference names the property exactly; a token name may drop its `color-`.
  const value = raw ? decl[name] : (decl[`color-${name}`] ?? decl[name]);
  if (value === undefined) throw new Error(`missing --${name}`);
  const ref = /^var\(--([\w-]+)\)$/.exec(value);
  return ref ? resolve(decl, ref[1], true) : value.toLowerCase();
}

type Rgba = [number, number, number, number];

/** Parses `#rrggbb` or `rgba(r, g, b, a)`. */
function parse(color: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255, 1];
  }
  const rgba = /^rgba\(([^)]+)\)$/.exec(color);
  if (!rgba) throw new Error(`cannot parse ${color}`);
  const [r, g, b, a] = rgba[1].split(",").map(Number);
  return [r, g, b, a];
}

/** `top` composited over the opaque `under`. */
function over([r, g, b, a]: Rgba, [R, G, B]: Rgba): Rgba {
  return [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a), 1];
}

/** WCAG relative luminance. */
function luminance([r, g, b]: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast of text `fg` on `bg`; translucent colours sit on the theme background. */
function contrast(decl: Record<string, string>, fg: string, bg: string): number {
  const base = parse(resolve(decl, "background"));
  const back = over(parse(resolve(decl, bg)), base);
  const front = over(parse(resolve(decl, fg)), back);
  const [hi, lo] = [luminance(front), luminance(back)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const themes = { dark: darkDecl, light: lightDecl };

test("primary is monochrome", () => {
  for (const decl of Object.values(themes)) {
    expect(resolve(decl, "primary")).toBe(resolve(decl, "foreground"));
    expect(resolve(decl, "primary-foreground")).toBe(resolve(decl, "background"));
  }
});

test("the accent stays subtle: soft accent surfaces (secondary buttons, chips) use white text", () => {
  for (const decl of Object.values(themes)) {
    expect(resolve(decl, "accent-soft-foreground")).toBe(resolve(decl, "foreground"));
    expect(resolve(decl, "accent-soft")).toBe(resolve(decl, "default"));
  }
});

test("attention is NexumAI's Signal Teal, with readable text on it", () => {
  expect(resolve(darkDecl, "attention")).toBe("#2dd8d3");
  expect(resolve(lightDecl, "attention")).toBe("#0b7471");
  for (const decl of Object.values(themes)) {
    expect(resolve(decl, "ring")).toBe(resolve(decl, "attention"));
    // Button text on the accent: dark text on bright teal, white on the light theme's deep teal.
    expect(contrast(decl, "accent-foreground", "attention")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(decl, "attention-text", "background")).toBeGreaterThanOrEqual(4.5);
  }
});

test("no violet remains", () => {
  const hits = Object.entries({ ...sources, "/src/index.css": css })
    .filter(([, text]) => /8654fb|6219f3/i.test(text))
    .map(([file]) => file);
  expect(hits).toEqual([]);
});

test("contrast meets AA", () => {
  const pairs: [string, string, number][] = [
    ["foreground", "background", 4.5],
    ["muted", "background", 4.5],
    ["muted", "surface", 4.5],
    ["attention-text", "background", 4.5],
    ["foreground", "secondary", 4.5],
    ["primary-foreground", "primary", 4.5],
    ["faint", "background", 3],
    ["attention", "background", 3],
    ["green", "background", 4.5],
    ["green", "background-secondary", 4.5],
    ["red", "background", 3],
    ["caution", "background", 4.5],
    ["warn-text", "warn-bg", 4.5],
    ["faint", "background-secondary", 3],
    ["muted", "background-secondary", 4.5],
    ["faint", "default", 3],
    ["attention-text", "attention-soft", 4.5],
  ];
  const fails: string[] = [];
  for (const [theme, decl] of Object.entries(themes)) {
    for (const [fg, bg, min] of pairs) {
      const ratio = contrast(decl, fg, bg);
      if (ratio < min) fails.push(`${theme} ${fg}/${bg}: ${ratio.toFixed(2)} < ${min}`);
    }
  }
  expect(fails).toEqual([]);
});

test("no serif", () => {
  const signin = readFileSync("src/features/signin/SignInScreen.tsx", "utf8");
  expect(signin).not.toMatch(/serif/);
  // Strip the allowed `sans-serif` fallbacks; any `serif` left is a serif family.
  expect(css.replace(/(?:ui-)?sans-serif/g, "")).not.toMatch(/serif/);
});

test("the dark theme uses Claude desktop's background colours", () => {
  expect(resolve(darkDecl, "background")).toBe("#191919");
  expect(resolve(darkDecl, "background-secondary")).toBe("#272625");
  expect(resolve(darkDecl, "surface")).toBe("#303030");
});

test("Settings' panel matches Claude desktop's Settings background", () => {
  expect(resolve(darkDecl, "panel")).toBe("#1f1f1f");
  expect(css).toMatch(/--color-panel: var\(--panel\)/);
});

test("Settings' fields and buttons match Claude desktop's Settings", () => {
  expect(resolve(darkDecl, "panel-field")).toBe("#2a2a2a");
  expect(resolve(darkDecl, "panel-button")).toBe("#404040");
  // Scoped to the Settings window: fields take the field colour, outline and secondary buttons fill.
  expect(css).toMatch(/\.settings-panel\s*\{[^}]*--field-background: var\(--panel-field\)/);
  expect(css).toMatch(
    /\.settings-panel \.button--outline[^{]*\{[^}]*--button-bg: var\(--panel-button\)/,
  );
});

test("body, muted and faint text meet WCAG AA (4.5:1) on every background they sit on", () => {
  const fails: string[] = [];
  for (const [name, decl] of Object.entries(themes))
    for (const fg of ["foreground", "muted", "faint"])
      for (const bg of [
        "background",
        "background-secondary",
        "surface",
        "surface-secondary",
        "panel",
        "panel-field",
      ]) {
        const ratio = contrast(decl, fg, bg);
        if (ratio < 4.5) fails.push(`${name} ${fg}/${bg}: ${ratio.toFixed(2)}`);
      }
  expect(fails).toEqual([]);
});

test("every focusable control has a keyboard focus ring unless it draws its own", () => {
  // Zero specificity (:where), so a component's own focus style still wins.
  expect(css).toMatch(/:where\(\s*button[^{]*\):focus-visible\s*\{[^}]*outline:/);
});
