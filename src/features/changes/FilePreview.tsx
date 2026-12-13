/**
 * A file shown in the right panel, read-only and beside the chat (never in
 * its place): a header with back, the path and "Open in {editor}", then the
 * file's diff when git sees changes in it, else its text with line numbers.
 */
import { ArrowLeftIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import * as api from "../../lib/api";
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
  const closePreview = useApp((s) => s.closePreview);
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
    setBody(undefined);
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
        <button
          type="button"
          aria-label={t("changes.back")}
          title={t("changes.back")}
          onClick={closePreview}
          className="grid h-6 w-6 flex-none place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden size={14} />
        </button>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={path}>
          {path}
        </span>
        {editor.current && (
          <button
            type="button"
            onClick={() => void editor.open(target)}
            className="flex-none rounded-md px-1.5 py-0.5 text-[11.5px] text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {t("sidebar.openIn", { name: editor.current.name })}
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        {body === undefined ? (
          <p className="px-1.5 text-[12px] text-faint">{t("chat.mention.loading")}</p>
        ) : body === null ? (
          <p className="px-1.5 text-[12px] text-muted-foreground">{t("changes.noPreview")}</p>
        ) : "diff" in body ? (
          <DiffBlock path={path} unified={body.diff} />
        ) : (
          <TextLines text={body.text} />
        )}
      </div>
    </div>
  );
}

/** A file's text, one numbered row per line, in mono. */
// shortcut: every line is a DOM row (files are capped at 1 MiB); virtualize if big files lag.
function TextLines({ text }: { text: string }) {
  const lines = text.replace(/\n$/, "").split("\n");
  return (
    <pre className="font-mono text-[12px] leading-[1.6] select-text">
      {lines.map((l, i) => (
        <div key={i} className="flex">
          <span className="w-9 flex-none pr-2.5 text-right text-faint select-none">{i + 1}</span>
          <span className="whitespace-pre">{l || " "}</span>
        </div>
      ))}
    </pre>
  );
}
