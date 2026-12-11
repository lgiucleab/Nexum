/**
 * Chat attachments in the browser: the composer's pending files (checked
 * against the same limits as the backend, so a refusal shows at once) and the
 * chips that show them, before sending and in sent messages.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileIcon, XIcon } from "../../components/icons";
import { Dialog, DialogContent, DialogTitle } from "../../components/ui/dialog";
import * as api from "../../lib/api";

const MB = 1024 * 1024;
/** Supported extensions with their type and size limit (as in `attachments.rs`). */
const KINDS: Record<string, { mime: string; limit: number; label: string }> = {
  png: { mime: "image/png", limit: 5 * MB, label: "5 MB" },
  jpg: { mime: "image/jpeg", limit: 5 * MB, label: "5 MB" },
  jpeg: { mime: "image/jpeg", limit: 5 * MB, label: "5 MB" },
  gif: { mime: "image/gif", limit: 5 * MB, label: "5 MB" },
  webp: { mime: "image/webp", limit: 5 * MB, label: "5 MB" },
  md: { mime: "text/markdown", limit: 1 * MB, label: "1 MB" },
  pdf: { mime: "application/pdf", limit: 32 * MB, label: "32 MB" },
};
/** Most attachments in one message. */
export const MAX_ATTACHMENTS = 10;

/** A file waiting in the composer. `preview` is an object URL for pasted or dropped images. */
export type Pending = {
  name: string;
  mime: string;
  source: api.AttachmentSource;
  preview?: string;
};

/** The file name at the end of a path (either separator). */
export const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** The kind of a file name, or undefined when it can't be attached. */
const kindOf = (name: string) => KINDS[name.split(".").pop()?.toLowerCase() ?? ""];

/**
 * Turns a pasted or dropped file into a pending attachment, or the reason it
 * can't be one (an i18n key with its values).
 */
export async function fromFile(
  file: File,
  stage: (name: string, bytes: Uint8Array) => Promise<string>,
): Promise<Pending | { error: string; values?: Record<string, string> }> {
  const kind = kindOf(file.name);
  if (!kind) return { error: "chat.attach.type" };
  if (file.size > kind.limit)
    return { error: "chat.attach.tooBig", values: { name: file.name, limit: kind.label } };
  let path: string;
  try {
    path = await stage(file.name, new Uint8Array(await file.arrayBuffer()));
  } catch (e) {
    // The backend's reason (e.g. the contents don't match the name).
    const code = (e as { code?: string }).code;
    return { error: code ? `errors.${code}` : "chat.attach.type" };
  }
  const preview = kind.mime.startsWith("image/") ? URL.createObjectURL(file) : undefined;
  return { name: file.name, mime: kind.mime, source: { path }, preview };
}

/** A picked file from disk (the backend checks its size on send). */
export function fromPath(path: string): Pending | { error: string } {
  const name = baseName(path);
  const kind = kindOf(name);
  return kind ? { name, mime: kind.mime, source: { path } } : { error: "chat.attach.type" };
}

/** Loads a saved image for display; undefined until loaded or when it can't be read. */
function useSavedImage(path: string | undefined, mime: string) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!path || !mime.startsWith("image/")) return;
    let live = true;
    let made: string | undefined;
    api
      .attachmentsRead(path)
      .then((buf) => {
        made = URL.createObjectURL(new Blob([buf], { type: mime }));
        if (live) setUrl(made);
      })
      .catch(() => {});
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path, mime]);
  return url;
}

/** One chip: a thumbnail for an image that can be shown, otherwise an icon and the name. */
function Chip(p: {
  name: string;
  mime: string;
  image?: string;
  /** Saved on another device: no local copy to show. */
  elsewhere?: boolean;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  const remove = p.onRemove && (
    <button
      type="button"
      aria-label={t("chat.attach.remove", { name: p.name })}
      onClick={p.onRemove}
      className="ml-1 rounded text-faint hover:text-foreground"
    >
      <XIcon width={11} height={11} />
    </button>
  );
  if (p.image)
    return (
      <span className="relative inline-flex">
        <img
          src={p.image}
          alt={p.name}
          title={p.name}
          className="h-16 w-16 rounded-md border border-input object-cover"
        />
        {remove && (
          <span className="absolute top-0.5 right-0.5 rounded bg-card/90 px-0.5">{remove}</span>
        )}
      </span>
    );
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-input bg-muted px-2 py-1 text-[12px]">
      <FileIcon className="shrink-0 text-muted-foreground" />
      <span className="max-w-48 shrink-0 truncate">{p.name}</span>
      {p.elsewhere && <span className="truncate text-faint">{t("chat.attach.elsewhere")}</span>}
      {remove}
    </span>
  );
}

/** A sent attachment: a 96 px thumbnail that opens larger when there is a local copy. */
function SavedChip({ a }: { a: api.AttachmentRef }) {
  const { t } = useTranslation();
  const image = useSavedImage(a.path, a.mime);
  const [open, setOpen] = useState(false);
  if (!image) return <Chip name={a.name} mime={a.mime} elsewhere={!a.path} />;
  return (
    <>
      <button
        type="button"
        aria-label={t("chat.attach.open")}
        onClick={() => setOpen(true)}
        className="rounded-md"
      >
        <img
          src={image}
          alt={a.name}
          title={a.name}
          className="h-24 w-24 rounded-md border border-input object-cover"
        />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="w-auto max-w-[90vw]">
          <DialogTitle>{a.name}</DialogTitle>
          <img src={image} alt={a.name} className="max-h-[80vh] max-w-full rounded-md" />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The chips of the composer's pending files. */
export function PendingChips(p: { items: Pending[]; onRemove: (index: number) => void }) {
  if (p.items.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5 pb-1.5">
      {p.items.map((a, i) => (
        <Chip
          key={`${i}-${a.name}`}
          name={a.name}
          mime={a.mime}
          image={a.preview}
          onRemove={() => p.onRemove(i)}
        />
      ))}
    </div>
  );
}

/** The chips under a sent message. */
export function SentChips({ items }: { items: api.AttachmentRef[] }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-start justify-end gap-1.5">
      {items.map((a, i) => (
        <SavedChip key={`${i}-${a.name}`} a={a} />
      ))}
    </div>
  );
}
