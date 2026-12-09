/**
 * The IDE view's editor: one Monaco editor that shows the active tab's text.
 * Each open file gets its own Monaco model (so undo history is per file);
 * the language comes from the file name. ⌘S / Ctrl+S calls `onSave`.
 */
import { useEffect, useRef, useState } from "react";
import type * as Monaco from "monaco-editor";

/** Props: a key for this view's models, the file, its text, and the change and save handlers. */
type Props = {
  scope: string;
  path: string;
  text: string;
  onChange: (text: string) => void;
  onSave: () => void;
};

/** The editor (blank until Monaco has loaded). */
export function CodeEditor({ scope, path, text, onChange, onSave }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [api, setApi] = useState<{
    m: typeof Monaco;
    editor: Monaco.editor.IStandaloneCodeEditor;
  } | null>(null);
  // The latest handlers, for Monaco's listeners that are set up once.
  const handlers = useRef({ onChange, onSave });
  useEffect(() => {
    handlers.current = { onChange, onSave };
  });

  useEffect(() => {
    let gone = false;
    let editor: Monaco.editor.IStandaloneCodeEditor | null = null;
    void import("./monaco").then(({ monaco: m }) => {
      if (gone || !host.current) return;
      editor = m.editor.create(host.current, {
        theme: "nexum",
        automaticLayout: true,
        minimap: { enabled: false },
        fontSize: 12.5,
        scrollBeyondLastLine: false,
      });
      editor.onDidChangeModelContent(() => handlers.current.onChange(editor!.getValue()));
      editor.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyS, () => handlers.current.onSave());
      setApi({ m, editor });
    });
    return () => {
      gone = true;
      editor?.dispose();
    };
  }, []);

  // Shows `path`, creating its model once; outside changes (a reload) replace its text.
  useEffect(() => {
    if (!api) return;
    const uri = api.m.Uri.file(`/${scope}/${path}`);
    const model = api.m.editor.getModel(uri) ?? api.m.editor.createModel(text, undefined, uri);
    if (model.getValue() !== text) model.setValue(text);
    if (api.editor.getModel() !== model) api.editor.setModel(model);
  }, [api, scope, path, text]);

  // Models of this scope go when the view does.
  useEffect(
    () => () => {
      if (!api) return;
      for (const model of api.m.editor.getModels())
        if (model.uri.path.startsWith(`/${scope}/`)) model.dispose();
    },
    [api, scope],
  );

  return <div ref={host} className="min-h-0 flex-1" />;
}
