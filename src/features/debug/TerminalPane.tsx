/**
 * Terminal pane for spike 5: an xterm.js view attached to the user's shell
 * running in a backend PTY (portable-pty). Keystrokes go to `pty_write`,
 * output comes back on a Tauri channel, and the PTY follows the view's size.
 */
import { Channel } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ptyKill, ptyOpenShell, ptyResize, ptyWrite, type PtyMessage } from "../../lib/api";
import { base64ToBytes } from "../../lib/base64";

/** Starts a program in a PTY sized `cols`×`rows`; returns its id. */
type OpenPty = (cols: number, rows: number, onOutput: Channel<PtyMessage>) => Promise<string>;

/**
 * Shows an interactive terminal: the user's shell, or whatever `open` starts
 * (e.g. an account's sign-in). The PTY is killed when the pane unmounts.
 */
export function TerminalPane({ open = ptyOpenShell }: { open?: OpenPty }) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const term = new Terminal({
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 13,
      cursorBlink: true,
      theme: { background: "#0a0a0a", foreground: "#e5e5e5", cursor: "#a3a3a3" },
    });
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
      else term.write(`\r\n${t("debug.terminal.exited", { code: m.code ?? "?" })}\r\n`);
    };

    open(term.cols, term.rows, channel)
      .then((ptyId) => {
        if (disposed) return void ptyKill(ptyId);
        id = ptyId;
      })
      .catch((e: { code: string }) =>
        term.write(`${t("debug.terminal.failed")}: ${t(`errors.${e.code}`)}\r\n`),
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
