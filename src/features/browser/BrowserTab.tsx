/**
 * A right panel Browser tab: any web page, in the one native webview that
 * Nexum lays over the panel's content area (see `src-tauri/src/browser.rs`)
 * for whichever browser tab is shown,
 * with a toolbar (back, forward, reload, the address, open in the system
 * browser), a chip per local address the project's terminals printed, and,
 * while there is nothing to show, a Run button for its saved commands.
 */
import { listen } from "@tauri-apps/api/event";
import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon, RotateCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Tip } from "../../components/ui/tooltip";
import {
  browserBounds,
  browserGo,
  browserHide,
  browserOpen,
  openLink,
  type ApiError,
  type BrowserReport,
  type BrowserTag,
  type BrowserTitle,
  type SavedCommand,
} from "../../lib/api";
import { cn } from "../../lib/cn";
import { shownAddress, useApp } from "../../stores/app";
import { usePanel } from "../../stores/panel";
import type { PanelTab } from "../../stores/tabs";
import { AddCommandDialog } from "../sidebar/AddCommandDialog";
import { browsable } from "./urls";

/** Between a chip's address and the command that printed it: punctuation, not a string. */
const DOT = " · ";
/** The right panel's 250ms slide, plus slack: the webview waits it out (it can't slide). */
const SETTLE_MS = 300;
/** What a native webview can't draw under: modal dialogs, and menus or popovers (checked for overlap). */
const MODALS = '[role="dialog"], [role="alertdialog"]';
const POPPERS = "[data-radix-popper-content-wrapper]";
const NONE: never[] = [];

/** A browser tab. */
type Page = Extract<PanelTab, { kind: "browser" }>;

/** A failed Browser or open-link call reaches the error bar. */
function reported(p: Promise<void>) {
  p.catch((e: ApiError) => useApp.setState({ error: e }));
}

/** Whether two rectangles overlap. */
function overlaps(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** Whether anything Nexum draws would sit over `area` (the webview would hide it). */
function covered(area: DOMRect): boolean {
  if (document.querySelector(MODALS)) return true;
  return [...document.querySelectorAll(POPPERS)].some((el) =>
    overlaps(el.getBoundingClientRect(), area),
  );
}

/** The element's rectangle as the backend takes it (CSS pixels are Tauri's logical pixels). */
function rectOf(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

/**
 * Keeps the native webview over `area` showing `src` for tab `tabId`: loaded
 * when either changes (unless the page itself just reported it), moved on every resize,
 * hidden while the panel is closed or sliding, while something covers it, and
 * once the tab goes away.
 */
function useWebview(
  area: React.RefObject<HTMLDivElement | null>,
  src: string | null,
  projectId: string,
  tabId: string,
) {
  const open = useApp((s) => s.rightPanel);
  const [settled, setSettled] = useState(false);
  const [hidden, setHidden] = useState(false);
  /** The address the webview has (loaded by us, or reported by the page). */
  const loaded = useRef<string | null>(null);
  /** The project and tab the webview's current load was started for (its reports are tagged with them). */
  const loadedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const id = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => {
      clearTimeout(id);
      setSettled(false);
    };
  }, [open]);

  // Radix mounts dialogs, menus and popovers in portals under <body>.
  useEffect(() => {
    const check = () => setHidden(!!area.current && covered(area.current.getBoundingClientRect()));
    // A popper is placed a frame or two after it mounts: look again once it has moved.
    const observer = new MutationObserver(() => {
      check();
      requestAnimationFrame(() => requestAnimationFrame(check));
    });
    observer.observe(document.body, { childList: true, subtree: true });
    check();
    return () => observer.disconnect();
  }, [area]);

  const visible = open && settled && !hidden && src !== null;
  useEffect(() => {
    const el = area.current;
    if (!visible || !el || !src) return void reported(browserHide());
    const tag = `${projectId}\n${tabId}`;
    if (src !== loaded.current || tag !== loadedFor.current) {
      loaded.current = src;
      loadedFor.current = tag;
      reported(browserOpen(src, rectOf(el), projectId, tabId));
    }
    reported(browserBounds(rectOf(el)));
    const place = () => reported(browserBounds(rectOf(el)));
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [visible, src, area, projectId, tabId]);

  // While the panel's edge is dragged the area moves every frame, faster than a ResizeObserver
  // reports (and a move alone isn't reported at all): follow it frame by frame.
  const resizing = usePanel((s) => s.resizing);
  useEffect(() => {
    const el = area.current;
    if (!visible || !resizing || !el) return;
    let sent = "";
    let frame = requestAnimationFrame(function follow() {
      const rect = rectOf(el);
      const key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
      if (key !== sent) {
        sent = key;
        reported(browserBounds(rect));
      }
      frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, resizing, area]);

  // Gone with the tab (another item, a file preview, Settings): the webview must not linger on top.
  useEffect(() => () => reported(browserHide()), []);

  return loaded;
}

/** Browser tab `tab` of the active project (the right panel only shows with one). */
export function BrowserTab({ tab }: { tab: Page }) {
  const { t } = useTranslation();
  const projectId = useApp((s) => s.activeProject ?? "");
  const addresses = useApp((s) => s.addresses[projectId] ?? NONE);
  // Checked again here, so nothing that skipped the guard (a stale or restored address) is ever loaded.
  const src = useApp((s) => {
    const url = shownAddress(s, projectId, tab.url);
    return url && browsable(url);
  });
  const setPage = useApp((s) => s.setBrowserPage);
  const tabId = tab.id;
  /** Shows `url` in this tab (its old title goes with the old page). */
  const pick = (url: string) => setPage(projectId, tabId, { url, title: null });
  const [refused, setRefused] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const loaded = useWebview(area, src, projectId, tabId);

  // The page reports each address it lands on (links, redirects) and its title: this tab's now.
  useEffect(() => {
    // A load started for another project or tab (still reporting after a switch) is not this one's.
    const mine = (r: BrowserTag) => r.project === projectId && r.tab === tabId;
    const offUrl = listen<BrowserReport>("browser://url", (e) => {
      if (!mine(e.payload)) return;
      loaded.current = e.payload.url;
      setPage(projectId, tabId, { url: e.payload.url, title: null });
    });
    const offTitle = listen<BrowserTitle>("browser://title", (e) => {
      if (mine(e.payload)) setPage(projectId, tabId, { title: e.payload.title || null });
    });
    return () => {
      void offUrl.then((f) => f());
      void offTitle.then((f) => f());
    };
  }, [setPage, loaded, projectId, tabId]);

  const icon =
    "grid h-6 w-6 flex-none place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40";

  /** Loads a typed address, or says why it can't. */
  function go(text: string) {
    const url = browsable(text);
    setRefused(!url);
    if (url) pick(url);
  }

  /** A toolbar button. */
  const tool = (label: string, Icon: typeof ArrowLeftIcon, onClick: () => void) => (
    <Tip label={label}>
      <button type="button" aria-label={label} disabled={!src} onClick={onClick} className={icon}>
        <Icon aria-hidden size={14} />
      </button>
    </Tip>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
        {tool(t("browser.back"), ArrowLeftIcon, () => reported(browserGo("back")))}
        {tool(t("browser.forward"), ArrowRightIcon, () => reported(browserGo("forward")))}
        {tool(t("browser.reload"), RotateCwIcon, () => reported(browserGo("reload")))}
        <AddressField key={src ?? ""} value={src ?? ""} onGo={go} />
        {tool(t("browser.openExternal"), ExternalLinkIcon, () => src && reported(openLink(src)))}
      </div>
      {refused && (
        <p className="border-b border-border px-3 py-1.5 text-[12.5px] text-muted-foreground">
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
                  pick(a.url);
                }}
                className={cn(
                  "max-w-full truncate rounded-md border border-border px-2 py-0.5 font-mono text-[12px]",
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
      {/* The native webview is laid over this area; it stays empty in the DOM. */}
      <div ref={area} data-webview-area className="flex min-h-0 flex-1 flex-col">
        {!src && <Empty projectId={projectId} />}
      </div>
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
        className="w-full rounded-md border border-input bg-background px-2 py-0.5 font-mono text-[12.5px] text-foreground outline-none focus:border-attention"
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
    "rounded-[7px] bg-primary px-3 py-1 text-[13px] font-semibold text-primary-foreground";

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
      <p className="text-[13.5px] text-foreground">{t("browser.emptyTitle")}</p>
      <p className="text-[12.5px] text-muted-foreground">{t("browser.emptyHint")}</p>
      {commands.length === 1 && (
        <p className="font-mono text-[12px] text-faint">{commands[0].command}</p>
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
