/**
 * Under a compare's two panes: one composer that sends to both chats, and
 * Stop both. Closing it gives each pane its own composer back.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { XIcon } from "../../components/icons";
import { findSession, useAppQuiet } from "../../stores/app";

/** The shared composer bar. */
export function CompareBar() {
  const { t } = useTranslation();
  const state = useAppQuiet([]);
  const [text, setText] = useState("");
  const ids = state.compare?.ids ?? [];
  const running = ids.some((id) => findSession(state, id)?.status === "running");

  /** Sends the text to both chats and clears the box. */
  function send() {
    if (!text.trim()) return;
    void state.sendBoth(text.trim());
    setText("");
  }

  return (
    <div className="flex-none border-t border-border bg-surface px-3.5 py-2.5">
      <textarea
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
        placeholder={t("compare.placeholder")}
        aria-label={t("compare.placeholder")}
        className="w-full resize-none bg-transparent text-[14px] outline-none placeholder:text-faint"
      />
      <div className="flex items-center gap-2 text-[13px] text-faint">
        {t("compare.hint")}
        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            disabled={!running}
            onClick={() => void state.stopBoth()}
            className="rounded-[7px] border border-input bg-default px-2.5 py-0.5 text-foreground disabled:opacity-40"
          >
            {t("compare.stopBoth")}
          </button>
          <button
            type="button"
            disabled={!text.trim()}
            onClick={send}
            className="rounded-[7px] bg-primary px-2.5 py-0.5 font-semibold text-primary-foreground disabled:opacity-40"
          >
            {t("compare.sendBoth")}
          </button>
          <button
            type="button"
            aria-label={t("compare.close")}
            onClick={state.closeCompare}
            className="grid h-6 w-6 place-items-center rounded-md text-muted hover:bg-default"
          >
            <XIcon width="12" height="12" />
          </button>
        </div>
      </div>
    </div>
  );
}
