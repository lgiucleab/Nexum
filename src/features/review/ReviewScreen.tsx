/**
 * The Review screen: the changed files on the left, the selected file's
 * chunks on the right with Keep / Unkeep / Undo, and comments on lines that
 * go to the chat as one prompt. Kept means staged in git.
 */
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../components/ui/dialog";
import { CheckIcon, XIcon } from "../../components/icons";
import { GitError, errorText } from "../changes/ChangesTab";
import { ConflictView } from "./ConflictView";
import type { DiffLine, Hunk } from "../../lib/api";
import { cn } from "../../lib/cn";
import { findSession, targetKey, useApp } from "../../stores/app";

const BTN =
  "rounded-[7px] border border-input bg-default px-2.5 py-0.5 text-[13px] disabled:opacity-40";

/** Line background and sign color per diff line kind. */
const LINE: Record<string, string> = { "+": "bg-green/10", "-": "bg-red/10" };

/** The whole screen; renders nothing when no review is open. */
export function ReviewScreen() {
  const { t } = useTranslation();
  const review = useApp((s) => s.review);
  const st = useApp((s) => {
    const st = s.review && s.git[targetKey(s.review.target)];
    return st && st !== "loading" ? st : undefined;
  });
  const files = st?.files;
  const resolveConflict = useApp((s) => s.resolveConflict);
  const restartConflicts = useApp((s) => s.restartConflicts);
  const markResolved = useApp((s) => s.markResolved);
  const endMerge = useApp((s) => s.endMerge);
  const select = useApp((s) => s.selectReviewFile);
  const close = useApp((s) => s.closeReview);
  const reviewWholeFile = useApp((s) => s.reviewWholeFile);
  const reviewChunk = useApp((s) => s.reviewChunk);
  // What the Undo dialog would revert: one chunk's patch, or the whole file.
  const [undo, setUndo] = useState<{ patch: string } | "file" | null>(null);
  // One git action at a time: a second click on a stale patch would fail.
  const [busy, setBusy] = useState(false);
  const error = useApp((s) => (s.review ? s.gitOutput[targetKey(s.review.target)] : undefined));
  if (!review) return null;
  /** Runs one action, locking the buttons until it ends. */
  const run = (action: () => Promise<void>) => {
    setBusy(true);
    void action().finally(() => setBusy(false));
  };
  const diff = review.diff;
  const left = diff?.hunks.filter((h) => !h.kept).length ?? 0;
  const conflict = review.conflict;
  const unresolved = files?.filter((f) => f.code === "U").length ?? 0;
  // Conflicted files first: they are what a merge is waiting on.
  const listed = [...(files ?? [])].sort((a, b) => +(b.code === "U") - +(a.code === "U"));
  const into = st?.branch ?? t("changes.detached");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {st?.merging && (
        <div className="flex items-center gap-2 border-b border-border bg-warn-bg px-4 py-1.5 text-[13px]">
          <b className="text-warn-text">{t("review.merging", { from: st.merging, into })}</b>
          {unresolved > 0 && (
            <span className="text-muted">{t("review.conflictsLeft", { count: unresolved })}</span>
          )}
          <AskToResolve merging={st.merging} into={into} />
          <div className="ml-auto flex gap-2">
            <Button
              type="button"
              disabled={busy}
              variant="outline"
              size="sm"
              onClick={() => run(() => endMerge(review.target, true))}
            >
              {t("review.abortMerge")}
            </Button>
            <Button
              type="button"
              disabled={busy || unresolved > 0}
              onClick={() => run(() => endMerge(review.target, false))}
              variant="default"
              size="sm"
            >
              {t("review.finishMerge")}
            </Button>
          </div>
        </div>
      )}
      <header className="flex items-center gap-2 border-b border-border px-4 py-2">
        <h1 className="text-[14px] font-semibold">{t("review.title")}</h1>
        {review.path && <span className="truncate font-mono text-[13px]">{review.path}</span>}
        {diff && diff.hunks.length > 0 && (
          <span className="text-[12.5px] text-faint">
            {left ? t("review.chunksLeft", { count: left }) : t("review.allKept")}
          </span>
        )}
        <div className="ml-auto flex gap-2">
          {conflict && (
            <>
              <Button
                type="button"
                disabled={busy}
                variant="outline"
                size="sm"
                onClick={() => run(restartConflicts)}
              >
                {t("review.startOver")}
              </Button>
              {/* For a file fixed by hand or by a chat, or with example markers in it. */}
              <Button
                type="button"
                disabled={busy}
                variant="outline"
                size="sm"
                onClick={() => run(markResolved)}
              >
                {t("review.markResolved")}
              </Button>
            </>
          )}
          {review.path && !conflict && (
            <>
              <Button
                type="button"
                disabled={busy}
                variant="outline"
                size="sm"
                onClick={() => setUndo("file")}
              >
                {t("review.undoFile")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => run(() => reviewWholeFile(false))}
              >
                {t("review.keepFile")}
              </Button>
            </>
          )}
          <Button
            type="button"
            variant="outline"
            className="flex items-center gap-1"
            onClick={close}
          >
            <XIcon />
            {t("review.close")}
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav className="w-60 shrink-0 overflow-y-auto border-r border-border py-2">
          <div className="px-3.5 pb-1 text-[12px] uppercase text-faint">{t("review.files")}</div>
          {listed.map((f) => (
            <button
              key={f.path}
              type="button"
              title={f.path}
              onClick={() => void select(f.path)}
              className={cn(
                "flex w-full items-center gap-2 px-3.5 py-1 text-left text-[13.5px]",
                f.path === review.path && "bg-default",
              )}
            >
              <span className="truncate font-mono">
                {f.path.slice(f.path.lastIndexOf("/") + 1)}
              </span>
              {(f.code === "?" || f.code === "A") && (
                <span className="text-[12px] text-green">{t("review.new")}</span>
              )}
              {f.code === "U" && (
                <span
                  aria-label={t("changes.status.U")}
                  className="ml-auto font-mono text-[12px] text-primary"
                >
                  {f.code}
                </span>
              )}
              {f.code !== "U" && f.staged && !f.unstaged && (
                <span role="img" aria-label={t("review.kept")} className="ml-auto text-green">
                  <CheckIcon />
                </span>
              )}
            </button>
          ))}
        </nav>

        <main className="min-w-0 flex-1 overflow-y-auto p-4">
          {files?.length === 0 ? (
            <p className="text-[13.5px] text-faint">{t("review.noChanges")}</p>
          ) : !review.path ? (
            <p className="text-[13.5px] text-faint">{t("review.pick")}</p>
          ) : conflict ? (
            <ConflictView
              conflict={conflict}
              ours={into}
              theirs={st?.merging ?? ""}
              busy={busy}
              onResolve={(index, side) => run(() => resolveConflict(index, side))}
            />
          ) : diff?.binary ? (
            <p className="text-[13.5px] text-faint">{t("review.binary")}</p>
          ) : (
            diff?.hunks.map((h) => (
              <Chunk
                key={h.header + h.kept}
                hunk={h}
                path={review.path!}
                untracked={diff.untracked}
                busy={busy}
                onKeep={() =>
                  run(() =>
                    diff.untracked
                      ? reviewWholeFile(false)
                      : reviewChunk(h.patch, h.kept ? "unkeep" : "keep"),
                  )
                }
                onUndo={() => setUndo(diff.untracked ? "file" : { patch: h.patch })}
              />
            ))
          )}
        </main>
      </div>

      {error && <GitError text={errorText(error, t)} target={review.target} />}
      <CommentsBar />

      <Dialog open={undo !== null} onOpenChange={(o) => !o && setUndo(null)}>
        <DialogContent>
          <DialogTitle>{t("review.undoTitle")}</DialogTitle>
          <DialogDescription>
            {t(undo === "file" ? "review.undoFileBody" : "review.undoChunkBody")}
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <DialogClose className={BTN}>{t("review.cancel")}</DialogClose>
            <button
              type="button"
              onClick={() => {
                const u = undo;
                if (u)
                  run(() => (u === "file" ? reviewWholeFile(true) : reviewChunk(u.patch, "undo")));
                setUndo(null);
              }}
              className="rounded-[7px] bg-red px-3 py-1 text-[13px] font-semibold text-background"
            >
              {t("review.undoConfirm")}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Props of one chunk card. An untracked file's single chunk acts on the whole file. */
type ChunkProps = {
  hunk: Hunk;
  path: string;
  untracked: boolean;
  busy: boolean;
  onKeep: () => void;
  onUndo: () => void;
};

/** One chunk: its header, Keep or Unkeep, Undo, and the lines with comments. */
function Chunk({ hunk, path, untracked, busy, onKeep, onUndo }: ChunkProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<DiffLine | null>(null);
  return (
    <section
      className={cn(
        "mb-3 overflow-hidden rounded-[9px] border border-border",
        hunk.kept && "opacity-70",
      )}
    >
      <div className="flex items-center gap-2 border-b border-border bg-default px-3 py-1">
        <span className="font-mono text-[12.5px] text-faint">{hunk.header}</span>
        {hunk.kept && (
          <span className="flex items-center gap-1 text-[12.5px] text-green">
            <CheckIcon />
            {t("review.kept")}
          </span>
        )}
        <div className="ml-auto flex gap-2">
          {!hunk.kept && (
            <Button type="button" disabled={busy} variant="outline" size="sm" onClick={onUndo}>
              {t("review.undo")}
            </Button>
          )}
          {(!hunk.kept || !untracked) && (
            <Button type="button" disabled={busy} variant="outline" size="sm" onClick={onKeep}>
              {t(hunk.kept ? "review.unkeep" : "review.keep")}
            </Button>
          )}
        </div>
      </div>
      <div className="font-mono text-[13px]">
        {hunk.lines.map((l, i) => (
          <div key={i}>
            <Row line={l} onComment={() => setOpen(l)} />
            <LineComments path={path} line={l} />
            {open === l && <CommentBox path={path} line={l} onDone={() => setOpen(null)} />}
          </div>
        ))}
      </div>
    </section>
  );
}

/** The number a comment points at: the new side, or the old one for a removed line. */
const lineNo = (l: DiffLine) => l.new ?? l.old ?? 0;

/** One diff line; its number is the button that opens a comment. */
function Row({ line, onComment }: { line: DiffLine; onComment: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={cn("flex", LINE[line.kind])}>
      <button
        type="button"
        aria-label={t("review.comment", { line: lineNo(line) })}
        onClick={onComment}
        className="w-12 shrink-0 pr-2 text-right text-faint hover:text-foreground"
      >
        {lineNo(line)}
      </button>
      <span className="w-4 shrink-0 text-faint">{line.kind}</span>
      <span className="wrap-break-word whitespace-pre-wrap">{line.text}</span>
    </div>
  );
}

/** Comments already added on this line, each with Remove. */
function LineComments({ path, line }: { path: string; line: DiffLine }) {
  const { t } = useTranslation();
  const all = useApp((s) => (s.review ? s.reviewComments[targetKey(s.review.target)] : undefined));
  const remove = useApp((s) => s.removeComment);
  return (all ?? []).map((c, i) =>
    c.path === path && c.line === lineNo(line) && c.code === line.text ? (
      <div
        key={i}
        className="mx-3 my-1 rounded-[7px] border border-border bg-default px-3 py-1.5 font-sans"
      >
        <div className="flex items-center text-[12px] text-faint">
          {t("review.yourComment", { line: c.line })}
          <button type="button" className="ml-auto" onClick={() => remove(i)}>
            {t("review.remove")}
          </button>
        </div>
        <div className="text-[13.5px]">{c.text}</div>
      </div>
    ) : null,
  );
}

/** The comment input under a line; Add saves it with the line's code. */
function CommentBox({ path, line, onDone }: { path: string; line: DiffLine; onDone: () => void }) {
  const { t } = useTranslation();
  const addComment = useApp((s) => s.addComment);
  const [text, setText] = useState("");
  const add = () => {
    if (!text.trim()) return;
    addComment({ path, line: lineNo(line), code: line.text, text: text.trim() });
    onDone();
  };
  return (
    <div className="mx-3 my-1 flex gap-2 font-sans">
      <Textarea
        autoFocus
        rows={2}
        value={text}
        placeholder={t("review.commentPlaceholder")}
        aria-label={t("review.commentPlaceholder")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            add();
          }
          if (e.key === "Escape") onDone();
        }}
        className="min-h-0 flex-1 text-[13.5px]"
      />
      <div className="flex flex-col gap-1">
        <Button type="button" variant="outline" size="sm" onClick={add}>
          {t("review.addComment")}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onDone}>
          {t("review.cancel")}
        </Button>
      </div>
    </div>
  );
}

/** The bar under the review: comment count, Discard, and Send to the chat. */
function CommentsBar() {
  const { t } = useTranslation();
  const target = useApp((s) => s.review?.target);
  const comments = useApp((s) => (target ? s.reviewComments[targetKey(target)] : undefined));
  const title = useApp((s) =>
    target && "sessionId" in target ? findSession(s, target.sessionId)?.title : undefined,
  );
  const discard = useApp((s) => s.discardComments);
  const send = useApp((s) => s.sendComments);
  if (!comments?.length) return null;
  return (
    <footer className="flex items-center gap-3 border-t border-border px-4 py-2 text-[13.5px]">
      <span>{t("review.comments", { count: comments.length })}</span>
      <div className="ml-auto flex items-center gap-2">
        {title === undefined && (
          <span className="text-[12.5px] text-faint">{t("review.sendNeedsChat")}</span>
        )}
        <Button type="button" variant="outline" size="sm" onClick={discard}>
          {t("review.discard")}
        </Button>
        {title !== undefined && (
          <Button type="button" onClick={() => void send()} variant="default" size="sm">
            {t("review.send", { title })}
          </Button>
        )}
      </div>
    </footer>
  );
}

/** "Ask <chat> to resolve": sends the chat of the merged branch the list of conflicted files. */
function AskToResolve({ merging, into }: { merging: string; into: string }) {
  const { t } = useTranslation();
  const target = useApp((s) => s.review?.target);
  const projectId = target && "projectId" in target ? target.projectId : undefined;
  const session = useApp((s) =>
    Object.values(s.sessions)
      .flat()
      // A side chat shares its main chat's branch; the main chat is the one to ask.
      .find((x) => x.branch === merging && x.projectId === projectId && !x.parentSessionId),
  );
  const folder = useApp((s) => s.projects.find((p) => p.id === projectId)?.path);
  const files = useApp((s) => {
    const st = target && s.git[targetKey(target)];
    return st && st !== "loading" ? st.files : undefined;
  });
  const send = useApp((s) => s.send);
  if (!session || !folder) return null;
  const conflicted = (files ?? []).filter((f) => f.code === "U").map((f) => `- ${f.path}`);
  if (conflicted.length === 0) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() =>
        void send(
          { sessionId: session.id },
          t("review.resolvePrompt", { from: merging, into, folder, files: conflicted.join("\n") }),
        )
      }
    >
      {t("review.askResolve", { title: session.title })}
    </Button>
  );
}
