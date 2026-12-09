/**
 * Monaco, set up for Nexum: its workers come from Nexum's own bundle (no CDN)
 * and a dark theme matches the app. Loaded on demand by `CodeEditor`, so the
 * editor's large bundle only loads the first time an IDE view opens.
 */
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";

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

export { monaco };
