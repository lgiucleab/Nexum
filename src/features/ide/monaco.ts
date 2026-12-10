/**
 * Monaco, set up for Nexum: its workers come from Nexum's own bundle (no CDN)
 * and its themes match the app's dark and light themes. Loaded on demand by `CodeEditor`, so the
 * editor's large bundle only loads the first time an IDE view opens.
 */
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { currentTheme, onThemeChange, type Theme } from "../../lib/theme";

self.MonacoEnvironment = {
  /** The worker for a language service; the plain one for everything else. */
  getWorker(_id, label) {
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
    if (label === "typescript" || label === "javascript") return new TsWorker();
    return new EditorWorker();
  },
};

monaco.editor.defineTheme("nexum", {
  base: "vs-dark",
  inherit: true,
  rules: [],
  colors: {
    "editor.background": "#0b0b0c",
    "editorGutter.background": "#0b0b0c",
    "editor.lineHighlightBackground": "#18181b",
    "editorLineNumber.foreground": "#64646c",
  },
});

monaco.editor.defineTheme("nexum-light", {
  base: "vs",
  inherit: true,
  rules: [],
  colors: {
    "editor.background": "#fafafa",
    "editorGutter.background": "#fafafa",
    "editor.lineHighlightBackground": "#f4f4f5",
    "editorLineNumber.foreground": "#92929b",
  },
});

/** Monaco's theme name for an app theme. */
export const monacoTheme = (theme: Theme) => (theme === "light" ? "nexum-light" : "nexum");

// Monaco's theme is global: every editor follows the app's theme.
onThemeChange((theme) => monaco.editor.setTheme(monacoTheme(theme)));

export { monaco, currentTheme };
