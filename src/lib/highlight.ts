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
  gnumakefile: "make",
  justfile: "just",
  jenkinsfile: "groovy",
  "cmakelists.txt": "cmake",
  "cargo.lock": "toml",
  "poetry.lock": "toml",
  "bun.lock": "jsonc",
  "flake.lock": "json",
  ".zshrc": "shellscript",
  ".bashrc": "shellscript",
  ".bash_profile": "shellscript",
  ".profile": "shellscript",
};

/** Extensions (and dotfile names) Shiki's grammars don't list, mapped to the closest grammar. */
const BY_EXT: Record<string, BundledLanguage> = {
  htm: "html",
  pyi: "python",
  h: "c",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  m: "objective-c",
  mm: "objective-cpp",
  pl: "perl",
  ex: "elixir",
  exs: "elixir",
  ml: "ocaml",
  psm1: "powershell",
  cfg: "ini",
  conf: "ini",
  env: "dotenv",
  svg: "xml",
  plist: "xml",
  xaml: "xml",
  csproj: "xml",
  props: "xml",
  gradle: "groovy",
  sol: "solidity",
  patch: "diff",
  webmanifest: "json",
  ipynb: "json",
  bib: "bibtex",
  el: "emacs-lisp",
  scm: "scheme",
  cr: "crystal",
  s: "asm",
  mk: "make",
  // Dotfiles: ignore lists and key = value configs read best as INI, the rc files as JSON.
  gitignore: "ini",
  dockerignore: "ini",
  gitattributes: "ini",
  editorconfig: "ini",
  npmrc: "ini",
  prettierrc: "json",
  eslintrc: "json",
  babelrc: "json",
};

/** Beyond this, colouring costs more than it gives: the file is shown plain. */
const MAX_CHARS = 300_000;

/** The Shiki language for a path, or null when none fits. */
export function langFor(path: string): BundledLanguage | null {
  const name = path.split("/").pop()!.toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  // `.env`, `.env.local`, `.env.production`: all dotenv.
  if (name === ".env" || name.startsWith(".env.")) return "dotenv";
  if (name.startsWith("dockerfile.")) return "docker";
  // A dotfile with no other dot (".gitignore") is named by what follows its dot.
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1) : "";
  if (BY_EXT[ext]) return BY_EXT[ext];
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
