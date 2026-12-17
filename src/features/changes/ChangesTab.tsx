/**
 * The Changes tab of the right panel, for the focused session's folder (its
 * worktree, else the project) or the active project: branch, commit box with
 * "Write with <CLI>", changed files, ahead/behind with Pull and Push, git's
 * last error, and the worktree card. A non-repository gets the init offer.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { BranchIcon, CheckIcon, ChevronIcon, XIcon } from "../../components/icons";
import type { TFunction } from "i18next";
import type { ApiError, GitTarget } from "../../lib/api";
import { findSession, panelTarget, targetKey, useApp } from "../../stores/app";
import { Alert, Button as HeroButton, ButtonGroup } from "@heroui/react";
import { ChangedFiles } from "./ChangedFiles";
import { WorktreeCard } from "./WorktreeCard";

/** Small bordered button used for Write and Abort. */
const BUTTON =
  "rounded-[7px] border border-input bg-default px-2.5 py-1 text-[13px] text-foreground disabled:opacity-40";

/** The tab for whatever the panel follows. */
export function ChangesTab() {
  const target = useApp(useShallow(panelTarget));
  if (!target) return null;
  // Keyed, so the commit message belongs to one target.
  return <Changes key={targetKey(target)} target={target} />;
}

/** The tab's content for one target. */
function Changes({ target }: { target: GitTarget }) {
  const { t } = useTranslation();
  const key = targetKey(target);
  const st = useApp((s) => s.git[key]);
  const error = useApp((s) => s.gitOutput[key]);
  const sessionId = "sessionId" in target ? target.sessionId : null;
  const session = useApp((s) => (sessionId ? findSession(s, sessionId) : undefined));
  const projectId = session?.projectId ?? ("projectId" in target ? target.projectId : null);
  const {
    refreshGit,
    commit,
    pull,
    push,
    initGit,
    writeMessage,
    openReview,
    openPreview,
    pullMerge,
    endMerge,
  } = useApp(
    useShallow((s) => ({
      refreshGit: s.refreshGit,
      commit: s.commit,
      pull: s.pull,
      push: s.push,
      initGit: s.initGit,
      writeMessage: s.writeMessage,
      openReview: s.openReview,
      openPreview: s.openPreview,
      pullMerge: s.pullMerge,
      endMerge: s.endMerge,
    })),
  );
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => void refreshGit(target), [key]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Runs one action at a time, so double clicks don't commit twice. */
  async function run(name: string, action: () => Promise<unknown>) {
    setPending(name);
    try {
      await action();
    } finally {
      setPending(null);
    }
  }

  if ((st === undefined || st === "loading") && error)
    return <GitError text={errorText(error, t)} target={target} />;
  if (st === undefined || st === "loading")
    return <p className="px-3.5 py-2 text-[13px] text-faint">{t("changes.loading")}</p>;
  if (st === null)
    return (
      <div className="m-3 flex flex-col gap-2.5 rounded-[10px] border border-dashed border-input p-3 text-[13px] text-muted">
        {t("changes.notRepo")}
        {projectId && (
          <button
            type="button"
            disabled={pending !== null}
            onClick={() => void run("init", () => initGit(projectId))}
            className={`${BUTTON} self-start`}
          >
            {t("changes.init")}
          </button>
        )}
      </div>
    );

  const canCommit = message.trim() !== "" && st.files.length > 0 && pending === null;
  const conflicts = st.files.filter((f) => f.code === "U").length;
  const sync = !st.upstream
    ? t("changes.noUpstream")
    : st.ahead === 0 && st.behind === 0
      ? t("changes.upToDate")
      : [
          st.ahead > 0 && t("changes.toPush", { count: st.ahead }),
          st.behind > 0 && t("changes.toPull", { count: st.behind }),
        ]
          .filter(Boolean)
          .join(" · ");

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex items-center gap-1.5 px-3.5 py-1 font-mono text-[13px] text-muted">
        <BranchIcon />
        <span className="truncate">{st.branch ?? t("changes.detached")}</span>
      </div>
      {st.merging && (
        <Alert status="warning" className="mx-3 my-1.5 w-auto text-[13px]">
          <Alert.Indicator />
          <Alert.Content className="gap-2">
            <Alert.Title>
              {t("changes.merging", {
                from: st.merging,
                into: st.branch ?? t("changes.detached"),
              })}
            </Alert.Title>
            {conflicts > 0 && (
              <Alert.Description>{t("changes.conflicts", { count: conflicts })}</Alert.Description>
            )}
            <div className="flex gap-1.5">
              {conflicts > 0 && (
                <button
                  type="button"
                  onClick={() => void openReview(target)}
                  className="rounded-[7px] bg-primary px-2.5 py-1 text-[13px] font-semibold text-primary-foreground"
                >
                  {t("changes.resolve")}
                </button>
              )}
              <button
                type="button"
                disabled={pending !== null}
                onClick={() => void run("abort", () => endMerge(target, true))}
                className={BUTTON}
              >
                {t("changes.abortMerge")}
              </button>
            </div>
          </Alert.Content>
        </Alert>
      )}
      <textarea
        aria-label={t("changes.message")}
        placeholder={t("changes.message")}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        rows={3}
        className="mx-3 my-1.5 resize-none rounded-lg border border-input bg-transparent px-2.5 py-2 text-[13.5px] text-foreground outline-none placeholder:text-faint focus:border-attention"
      />
      <div className="mx-3 my-1.5 flex gap-1.5">
        <button
          type="button"
          disabled={!canCommit}
          onClick={() =>
            void run("commit", async () => {
              if (await commit(target, message)) setMessage("");
            })
          }
          className="flex flex-1 items-center justify-center gap-1.5 rounded-[7px] bg-primary px-2.5 py-1 text-[13px] font-semibold text-primary-foreground disabled:opacity-40"
        >
          <CheckIcon />
          {/* Kept (staged) changes are all a commit takes once there are any. */}
          {t(st.files.some((f) => f.staged) ? "changes.commitKept" : "changes.commit")}
        </button>
        {session && (
          <button
            type="button"
            disabled={pending !== null || session.status === "running" || st.files.length === 0}
            onClick={() =>
              void run("write", async () => {
                const text = await writeMessage(session.id);
                if (text) setMessage(text);
              })
            }
            className={BUTTON}
          >
            {pending === "write"
              ? t("changes.writing")
              : `✦ ${t("changes.write", { name: t(`clients.${session.client}`) })}`}
          </button>
        )}
      </div>
      <div className="flex items-center gap-1 px-3.5 pt-2 pb-1 text-[13px] text-muted">
        <ChevronIcon className="rotate-90" />
        {t("changes.changeCount", { count: st.files.length })}
        {st.files.length > 0 && (
          <button
            type="button"
            onClick={() => void openReview(target)}
            className={`${BUTTON} ml-auto py-0.5`}
          >
            {t("review.open")}
          </button>
        )}
      </div>
      {st.files.length > 0 ? (
        <ChangedFiles
          files={st.files}
          onOpen={(path) =>
            // A conflicted file opens the Review screen's conflict view; the rest preview here.
            st.files.some((f) => f.path === path && f.code === "U")
              ? void openReview(target, path)
              : openPreview(target, path)
          }
        />
      ) : (
        <p className="px-3.5 py-1 text-[13px] text-faint">{t("changes.noChanges")}</p>
      )}
      <div className="mx-3 mt-3 flex items-center gap-1.5 text-[13px] text-muted">
        <span className="mr-auto">{sync}</span>
        {/* Pull and Push (and Merge when both sides moved on) are one HeroUI button group. */}
        <ButtonGroup size="sm" variant="outline">
          {/* Both sides moved on: a fast-forward pull can't work, a merge can. */}
          {st.ahead > 0 && st.behind > 0 && (
            <HeroButton
              isDisabled={pending !== null}
              onPress={() => void run("pullMerge", () => pullMerge(target))}
            >
              {t("changes.pullMerge")}
            </HeroButton>
          )}
          <HeroButton
            isDisabled={pending !== null}
            onPress={() => void run("pull", () => pull(target))}
          >
            {t("changes.pull")}
          </HeroButton>
          <HeroButton
            isDisabled={pending !== null}
            onPress={() => void run("push", () => push(target))}
          >
            {t("changes.push")}
          </HeroButton>
        </ButtonGroup>
      </div>
      {error && <GitError text={errorText(error, t)} target={target} />}
      {sessionId && <WorktreeCard sessionId={sessionId} />}
    </div>
  );
}

/** Git's or the CLI's own text for a failure, else the translated message. */
export function errorText(error: ApiError, t: TFunction): string {
  const own = (error.code === "git.failed" || error.code === "cli.failed") && error.message;
  return own || t(`errors.${error.code}`);
}

/** Git's last error for the target, dismissable. */
export function GitError({ text, target }: { text: string; target: GitTarget }) {
  const { t } = useTranslation();
  const key = targetKey(target);
  return (
    <div className="mx-3 mt-2.5 flex gap-2 rounded-md border border-red/40 bg-red/5 p-2 font-mono text-[12px] whitespace-pre-wrap text-red">
      <span className="min-w-0 flex-1 break-words">{text}</span>
      <button
        type="button"
        aria-label={t("changes.dismiss")}
        onClick={() =>
          useApp.setState((s) => {
            const rest = { ...s.gitOutput };
            delete rest[key];
            return { gitOutput: rest };
          })
        }
        className="self-start text-faint hover:text-foreground"
      >
        <XIcon />
      </button>
    </div>
  );
}
