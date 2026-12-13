/**
 * The right panel's Browser item: the project's local dev server in a
 * sandboxed frame, with a toolbar (back, forward, reload, the address, open
 * in the system browser), a chip per address its terminals printed, and,
 * while there is nothing to show, a Run button for its saved commands.
 */
import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon, RotateCwIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Tip } from "../../components/ui/tooltip";
import { openLink, type ApiError, type SavedCommand } from "../../lib/api";
import { cn } from "../../lib/cn";
import { shownAddress, useApp } from "../../stores/app";
import { AddCommandDialog } from "../sidebar/AddCommandDialog";
import { frameable } from "./urls";

/** Between a chip's address and the command that printed it: punctuation, not a string. */
const DOT = " · ";
/** No popups escaping the sandbox and no top navigation; popups reach the system browser (Rust). */
const SANDBOX = "allow-scripts allow-forms allow-same-origin allow-popups";
const NONE: never[] = [];

/** Opens `url` in the system browser; a refusal (a `javascript:` link) reaches the error bar. */
function openOutside(url: string) {
  openLink(url).catch((e: ApiError) => useApp.setState({ error: e }));
}

/** The Browser of the active project (the right panel only shows with one). */
export function BrowserTab() {
  const { t } = useTranslation();
  const projectId = useApp((s) => s.activeProject ?? "");
  const addresses = useApp((s) => s.addresses[projectId] ?? NONE);
  // Checked again here, so nothing that skipped the guard (a stale pick) is ever framed.
  const src = useApp((s) => {
    const url = shownAddress(s, projectId);
    return url && frameable(url);
  });
  const pick = useApp((s) => s.pickAddress);
  const [reloads, setReloads] = useState(0);
  const [refused, setRefused] = useState(false);

  const icon =
    "grid h-6 w-6 flex-none place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40";

  /** Shows a typed local address, or sends anything else to the system browser. */
  function go(text: string) {
    const url = frameable(text);
    setRefused(!url);
    if (url) pick(projectId, url);
    else openOutside(text.trim());
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
        {/* The frame is another origin: its history is only reachable through the window's. */}
        <Tip label={t("browser.back")}>
          <button
            type="button"
            aria-label={t("browser.back")}
            disabled={!src}
            onClick={() => history.back()}
            className={icon}
          >
            <ArrowLeftIcon aria-hidden size={14} />
          </button>
        </Tip>
        <Tip label={t("browser.forward")}>
          <button
            type="button"
            aria-label={t("browser.forward")}
            disabled={!src}
            onClick={() => history.forward()}
            className={icon}
          >
            <ArrowRightIcon aria-hidden size={14} />
          </button>
        </Tip>
        <Tip label={t("browser.reload")}>
          <button
            type="button"
            aria-label={t("browser.reload")}
            disabled={!src}
            onClick={() => setReloads((n) => n + 1)}
            className={icon}
          >
            <RotateCwIcon aria-hidden size={14} />
          </button>
        </Tip>
        <AddressField key={src ?? ""} value={src ?? ""} onGo={go} />
        <Tip label={t("browser.openExternal")}>
          <button
            type="button"
            aria-label={t("browser.openExternal")}
            disabled={!src}
            onClick={() => src && openOutside(src)}
            className={icon}
          >
            <ExternalLinkIcon aria-hidden size={14} />
          </button>
        </Tip>
      </div>
      {refused && (
        <p className="border-b border-border px-3 py-1.5 text-[11.5px] text-muted-foreground">
          {t("browser.refused")}
        </p>
      )}
      {addresses.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-b border-border px-2 py-1.5">
          {addresses.map((a) => {
            const on = a.url === src;
            return (
              <button
                key={a.url}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  setRefused(false);
                  pick(projectId, a.url);
                }}
                className={cn(
                  "max-w-full truncate rounded-md border border-border px-2 py-0.5 font-mono text-[11px]",
                  on
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {new URL(a.url).host}
                {a.source && <span className="text-faint">{DOT + a.source}</span>}
              </button>
            );
          })}
        </div>
      )}
      {src ? (
        // Keyed, so Reload loads the address afresh.
        <iframe
          key={`${src}#${reloads}`}
          src={src}
          sandbox={SANDBOX}
          title={t("browser.frame")}
          className="min-h-0 w-full flex-1 border-0 bg-white"
        />
      ) : (
        <Empty projectId={projectId} />
      )}
    </div>
  );
}

/** The address input; Enter shows it (or opens it outside). */
function AddressField({ value, onGo }: { value: string; onGo: (text: string) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState(value);
  return (
    <form
      className="min-w-0 flex-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onGo(text);
      }}
    >
      <input
        aria-label={t("browser.address")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        className="w-full rounded-md border border-input bg-background px-2 py-0.5 font-mono text-[11.5px] text-foreground outline-none focus:border-attention"
      />
    </form>
  );
}

/** Nothing to show yet: start a saved command, or add one. */
function Empty({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const commands = useApp((s) => s.commands[projectId] ?? NONE);
  const runCommand = useApp((s) => s.runCommand);
  const [adding, setAdding] = useState(false);
  const button =
    "rounded-[7px] bg-primary px-3 py-1 text-[12px] font-semibold text-primary-foreground";

  /** One command runs at once; several open a menu of them. */
  const run = (list: SavedCommand[]) =>
    list.length === 1 ? (
      <button type="button" className={button} onClick={() => void runCommand(list[0].id)}>
        {t("browser.run")}
      </button>
    ) : (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={button}>
            {t("browser.run")}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {list.map((c) => (
            <DropdownMenuItem
              key={c.id}
              className="font-mono"
              onSelect={() => void runCommand(c.id)}
            >
              {c.command}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    );

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <p className="text-[12.5px] text-foreground">{t("browser.emptyTitle")}</p>
      <p className="text-[11.5px] text-muted-foreground">{t("browser.emptyHint")}</p>
      {commands.length === 1 && (
        <p className="font-mono text-[11px] text-faint">{commands[0].command}</p>
      )}
      {commands.length > 0 ? (
        run(commands)
      ) : (
        <>
          <button type="button" className={button} onClick={() => setAdding(true)}>
            {t("browser.addCommand")}
          </button>
          <AddCommandDialog projectId={projectId} open={adding} onOpenChange={setAdding} />
        </>
      )}
    </div>
  );
}
