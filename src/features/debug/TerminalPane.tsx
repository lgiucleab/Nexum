/**
 * Terminal pane for spike 5: an xterm.js view attached to the user's shell
 * running in a backend PTY (portable-pty). Keystrokes go to `pty_write`,
 * output comes back on a Tauri channel, and the PTY follows the view's size.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { base64ToBytes } from "../../lib/base64";

/** A message on the PTY channel (mirrors `PtyMessage` in commands.rs). */
type PtyMessage = { kind: "data"; data: string } | { kind: "exit"; code: number | null };

/** Shows an interactive shell. The PTY is killed when the pane unmounts. */
export function TerminalPane() {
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

    invoke<string>("pty_open_shell", { cols: term.cols, rows: term.rows, onOutput: channel })
      .then((ptyId) => {
        if (disposed) return void invoke("pty_kill", { id: ptyId });
        id = ptyId;
      })
      .catch((e) => term.write(`${t("debug.terminal.failed")}: ${e}\r\n`));

    const input = term.onData((data) => id && void invoke("pty_write", { id, data }));
    const observer = new ResizeObserver(() => {
      fit.fit();
      if (id) void invoke("pty_resize", { id, cols: term.cols, rows: term.rows });
    });
    observer.observe(host.current!);

    return () => {
      disposed = true;
      observer.disconnect();
      input.dispose();
      if (id) void invoke("pty_kill", { id });
      term.dispose();
    };
  }, [t]);

  return <div ref={host} className="h-full w-full overflow-hidden p-2" />;
}
