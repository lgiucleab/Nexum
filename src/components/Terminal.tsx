/**
 * Built-in terminal: an xterm.js view attached to a program running in a
 * backend PTY (portable-pty). Keystrokes go to `pty_write`,
 * output comes back on a Tauri channel, and the PTY follows the view's size.
 */
import { Channel } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal as XTerm } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ptyKill, ptyOpenShell, ptyResize, ptyWrite, type PtyMessage } from "../lib/api";
import { base64ToBytes } from "../lib/base64";

/** Starts a program in a PTY sized `cols`×`rows`; returns its id. */
export type OpenPty = (
  cols: number,
  rows: number,
  onOutput: Channel<PtyMessage>,
) => Promise<string>;

/** How every Nexum terminal looks (this one and the registry's). */
export const XTERM_OPTIONS: ConstructorParameters<typeof XTerm>[0] = {
  fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  fontSize: 12,
  cursorBlink: true,
  theme: { background: "#0b0b0c", foreground: "#d4d4d8", cursor: "#9a9aa2" },
};

/** The user's shell in the home folder. */
const openHomeShell: OpenPty = (cols, rows, onOutput) => ptyOpenShell(null, cols, rows, onOutput);

/**
 * Shows an interactive terminal: the user's shell, or whatever `open` starts
 * (e.g. an account's sign-in). The PTY is killed when the pane unmounts.
 * `onExit` hears the process's exit code.
 */
export function Terminal({
  open = openHomeShell,
  onExit,
}: {
  open?: OpenPty;
  onExit?: (code: number | null) => void;
}) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  // A ref, so a new callback does not restart the PTY.
  const exited = useRef(onExit);
  useEffect(() => {
    exited.current = onExit;
  });

  useEffect(() => {
    const term = new XTerm(XTERM_OPTIONS);
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current!);
    fit.fit();

    // React StrictMode mounts effects twice in development; `disposed` stops
    // a PTY that finishes opening after its pane was already torn down.
    let disposed = false;
    let id: string | null = null;
    const channel = new Channel<PtyMessage>();
    channel.onmessage = (m) => {
      if (m.kind === "data") term.write(base64ToBytes(m.data));
      else {
        term.write(`\r\n${t("terminal.exited", { code: m.code ?? "?" })}\r\n`);
        exited.current?.(m.code);
      }
    };

    open(term.cols, term.rows, channel)
      .then((ptyId) => {
        if (disposed) return void ptyKill(ptyId);
        id = ptyId;
      })
      .catch((e: { code: string }) =>
        term.write(`${t("terminal.failed")}: ${t(`errors.${e.code}`)}\r\n`),
      );

    const input = term.onData((data) => id && void ptyWrite(id, data));
    const observer = new ResizeObserver(() => {
      fit.fit();
      if (id) void ptyResize(id, term.cols, term.rows);
    });
    observer.observe(host.current!);

    return () => {
      disposed = true;
      observer.disconnect();
      input.dispose();
      if (id) void ptyKill(id);
      term.dispose();
    };
  }, [t, open]);

  return <div ref={host} className="h-full w-full overflow-hidden p-2" />;
}
