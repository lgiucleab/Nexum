/**
 * Syntax colouring for file previews, with Shiki (VS Code's grammars). Each token carries
 * both a light and a dark colour as CSS variables (`--shiki-light`, `--shiki-dark`); the
 * app's theme picks one in `index.css`. Grammars load on first use of their language.
 */
import {
  bundledLanguages,
  createHighlighter,
  createJavaScriptRegexEngine,
  type BundledLanguage,
  type Highlighter,
  type ThemedToken,
} from "shiki";

/** Muted themes that sit well on the app's warm greys. */
const THEMES = { light: "vitesse-light", dark: "vitesse-dark" } as const;

/** Files known by name rather than extension. */
const BY_NAME: Record<string, BundledLanguage> = {
  dockerfile: "docker",
  makefile: "make",
  justfile: "just",
  ".gitignore": "ini",
  ".env": "dotenv",
};

/** Beyond this, colouring costs more than it gives: the file is shown plain. */
const MAX_CHARS = 300_000;

/** The Shiki language for a path, or null when none fits. */
export function langFor(path: string): BundledLanguage | null {
  const name = path.split("/").pop()!.toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1) : "";
  return ext && ext in bundledLanguages ? (ext as BundledLanguage) : null;
}

/** One highlighter for the app; the JS regex engine needs no WebAssembly. */
let shared: Promise<Highlighter> | null = null;

/** The text's tokens, line by line, or null when the file isn't coloured. */
export async function highlight(text: string, path: string): Promise<ThemedToken[][] | null> {
  const lang = langFor(path);
  if (!lang || text.length > MAX_CHARS) return null;
  shared ??= createHighlighter({
    themes: Object.values(THEMES),
    langs: [],
    engine: createJavaScriptRegexEngine(),
  });
  const hl = await shared;
  await hl.loadLanguage(lang);
  // defaultColor false: no plain `color`, only the two variables the theme picks from.
  return hl.codeToTokens(text.replace(/\n$/, ""), { lang, themes: THEMES, defaultColor: false })
    .tokens;
}
