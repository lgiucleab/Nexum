/** The strip under the error bar that offers a new Nexum version. */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { openLink } from "../../lib/api";
import { useApp } from "../../stores/app";
import { RELEASES_URL, useUpdates } from "./store";

const strip =
  "flex w-full max-w-[640px] items-center gap-2 rounded-xl border border-input bg-surface px-3.5 py-2 text-[13px] shadow-lg";
const button = "rounded-md border border-input px-2 py-0.5 hover:text-foreground";

/** The update banner; renders nothing without news. */
export function UpdateBanner() {
  const { t, i18n } = useTranslation();
  const { update, phase, progress, hidden, install, later } = useUpdates();
  // A restart kills every child process: chat turns, CLI views, shells and commands.
  const running = useApp(
    (s) =>
      Object.values(s.running).some(Boolean) ||
      Object.values(s.sessions).some((list) => list.some((x) => x.status === "running")),
  );
  const [confirming, setConfirming] = useState(false);

  // "Up to date" is an answer to a click: it goes away on its own.
  useEffect(() => {
    if (phase !== "upToDate") return;
    const id = setTimeout(() => useUpdates.setState({ phase: "idle" }), 4000);
    return () => clearTimeout(id);
  }, [phase]);

  if (phase === "upToDate")
    return (
      <div role="status" className={strip}>
        {t("updates.upToDate")}
      </div>
    );
  if (!update || hidden || phase === "idle") return null;

  const pct =
    progress === null
      ? ""
      : new Intl.NumberFormat(i18n.language, { style: "percent" }).format(progress);
  return (
    <div role="status" className={strip}>
      <span className="flex-1">
        {phase === "downloading"
          ? t("updates.downloading", { pct })
          : phase === "failed"
            ? t("updates.failed")
            : confirming
              ? t("updates.confirmRunning")
              : t("updates.ready", { version: update.version })}
      </span>
      {phase === "found" && !confirming && (
        <>
          <button
            type="button"
            className={button}
            onClick={() => (running ? setConfirming(true) : void install())}
          >
            {t("updates.restart")}
          </button>
          <button type="button" className={button} onClick={later}>
            {t("updates.later")}
          </button>
        </>
      )}
      {phase === "found" && confirming && (
        <>
          <button
            type="button"
            className={button}
            onClick={() => {
              setConfirming(false);
              void install();
            }}
          >
            {t("updates.restartAnyway")}
          </button>
          <button type="button" className={button} onClick={() => setConfirming(false)}>
            {t("updates.cancel")}
          </button>
        </>
      )}
      {phase === "failed" && (
        <>
          <button type="button" className={button} onClick={() => void openLink(RELEASES_URL)}>
            {t("updates.download")}
          </button>
          <button type="button" className={button} onClick={later}>
            {t("updates.later")}
          </button>
        </>
      )}
    </div>
  );
}
