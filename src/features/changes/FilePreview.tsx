/**
 * A file shown in a right panel tab, read-only and beside the chat (never in
 * its place): a header with the path and "Open in {editor}", then the
 * file's diff when git sees changes in it, else its text with line numbers.
 */
import { useEffect, useState, type CSSProperties } from "react";
import type { ThemedToken } from "shiki";
import { useTranslation } from "react-i18next";
import * as api from "../../lib/api";
import { highlight } from "../../lib/highlight";
import type { FileDiff, GitTarget } from "../../lib/api";
import { targetKey, useApp } from "../../stores/app";
import { DiffBlock } from "../chat/CodeBlock";
import { useEditor } from "../sidebar/OpenInEditor";

/** What was read: a diff, the text, or null when the file can't be previewed. */
type Body = { diff: string } | { text: string } | null;

/** A review diff's chunks as one unified diff, for `DiffBlock`. */
function unified(d: FileDiff): string {
  return d.hunks.flatMap((h) => [h.header, ...h.lines.map((l) => l.kind + l.text)]).join("\n");
}

/** Props: the folder and the file (a `/` path relative to it). */
type Props = { target: GitTarget; path: string };

/** The preview of one file. */
export function FilePreview({ target, path }: Props) {
  const { t } = useTranslation();
  const key = targetKey(target);
  // Whether git sees changes in the file: then its diff is what's worth showing.
  const changed = useApp((s) => {
    const st = s.git[key];
    return !!st && st !== "loading" && st.files.some((f) => f.path === path);
  });
  const editor = useEditor();
  const [body, setBody] = useState<Body | undefined>(undefined);

  useEffect(() => {
    let live = true;
    const read: Promise<Body> = changed
      ? api.reviewDiff(target, path).then((d) => (d.binary ? null : { diff: unified(d) }))
      : api.filesRead(target, path).then((text) => ({ text }));
    read.catch(() => null).then((b) => live && setBody(b));
    return () => {
      live = false;
    };
    // `target` is the same folder as long as its key is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, path, changed]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 border-b border-border px-2 py-1.5">
        <span className="min-w-0 flex-1 truncate font-mono text-[13px]" title={path}>
          {path}
        </span>
        {editor.current && (
          <button
            type="button"
            onClick={() => void editor.open(target, path)}
            className="flex-none rounded-md px-1.5 py-0.5 text-[12.5px] text-muted hover:bg-default hover:text-foreground"
          >
            {t("sidebar.openIn", { name: editor.current.name })}
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        {body === undefined ? (
          <p className="px-1.5 text-[13px] text-faint">{t("chat.mention.loading")}</p>
        ) : body === null ? (
          <p className="px-1.5 text-[13px] text-muted">{t("changes.noPreview")}</p>
        ) : "diff" in body ? (
          <DiffBlock path={path} unified={body.diff} />
        ) : (
          <TextLines text={body.text} path={path} />
        )}
      </div>
    </div>
  );
}

/** A file's text, one numbered row per line, in mono; coloured once Shiki has read it. */
// shortcut: every line is a DOM row (files are capped at 1 MiB); virtualize if big files lag.
function TextLines({ text, path }: { text: string; path: string }) {
  const lines = text.replace(/\n$/, "").split("\n");
  // Plain text first, then the coloured tokens when they're ready (null: no known language).
  // Keyed by the text they came from, so a new file never shows the last file's colours.
  const [done, setDone] = useState<{ text: string; tokens: ThemedToken[][] | null } | null>(null);
  useEffect(() => {
    let live = true;
    highlight(text, path)
      .catch(() => null)
      .then((tokens) => live && setDone({ text, tokens }));
    return () => {
      live = false;
    };
  }, [text, path]);
  const tokens = done?.text === text ? done.tokens : null;
  return (
    <pre className="font-mono text-[13px] leading-[1.6] select-text">
      {lines.map((l, i) => (
        <div key={i} className="flex">
          <span className="w-9 flex-none pr-2.5 text-right text-faint select-none">{i + 1}</span>
          <span className="whitespace-pre">
            {tokens?.[i]
              ? tokens[i].map((tk, j) => (
                  <span key={j} className="shiki-token" style={tk.htmlStyle as CSSProperties}>
                    {tk.content}
                  </span>
                ))
              : l || " "}
          </span>
        </div>
      ))}
    </pre>
  );
}
