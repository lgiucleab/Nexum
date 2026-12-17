/**
 * Tests for the file preview's syntax colouring (Shiki).
 */
import { bundledLanguages } from "shiki";
import { expect, test } from "vitest";
import { highlight, langFor } from "./highlight";

test("picks the language from the extension or the file name", () => {
  expect(langFor("src/App.tsx")).toBe("tsx");
  expect(langFor("Cargo.TOML")).toBe("toml");
  expect(langFor("deploy/Dockerfile")).toBe("docker");
  expect(langFor("notes.unknownext")).toBeNull();
});

test("common files the grammars don't name directly still get a language", () => {
  const cases: Record<string, string> = {
    "include/a.h": "c",
    "src/a.hpp": "cpp",
    "src/a.cc": "cpp",
    "index.htm": "html",
    "stubs.pyi": "python",
    "lib/app.ex": "elixir",
    "icon.svg": "xml",
    "Info.plist": "xml",
    "App.csproj": "xml",
    "build.gradle": "groovy",
    "fix.patch": "diff",
    "site.webmanifest": "json",
    "nb.ipynb": "json",
    "nginx.conf": "ini",
    "setup.cfg": "ini",
    "Cargo.lock": "toml",
    "bun.lock": "jsonc",
    ".gitignore": "ini",
    ".dockerignore": "ini",
    ".editorconfig": "ini",
    ".npmrc": "ini",
    ".prettierrc": "json",
    ".env.local": "dotenv",
    ".zshrc": "shellscript",
    "Dockerfile.dev": "docker",
    "CMakeLists.txt": "cmake",
    Jenkinsfile: "groovy",
    "rules.mk": "make",
  };
  for (const [path, lang] of Object.entries(cases)) {
    expect([path, langFor(path)]).toEqual([path, lang]);
    expect(lang in bundledLanguages).toBe(true);
  }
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
