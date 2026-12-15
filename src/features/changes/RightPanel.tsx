/**
 * The right panel beside the pane grid, resizable by its left edge: a row of
 * tabs (each a menu item, a browser page or a file preview, kept per
 * project) with + (a small card of the items: Changes, Browser, Files,
 * Terminal, Agent, then Side chat and Background tasks below a divider, with
 * each item's info, shortcut or badge), the active tab below
 * it (the same items when the last tab was closed), the item shortcuts, and
 * the button that shows or hides the panel.
 */
import {
  ActivityIcon,
  BotIcon,
  FileDiffIcon,
  FileIcon,
  FolderIcon,
  GlobeIcon,
  LayoutListIcon,
  MessagesSquareIcon,
  PanelRightIcon,
  PlusIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { TerminalIcon } from "../../components/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Tip } from "../../components/ui/tooltip";
import { cn } from "../../lib/cn";
import { isMac, modHeld, modLabel } from "../../lib/platform";
import { activeTab, panelTarget, shownAddress, tabsOf, targetKey, useApp } from "../../stores/app";
import { clampWidth, MIN_WIDTH, usePanel } from "../../stores/panel";
import type { ItemKind, PanelTab } from "../../stores/tabs";
import { BrowserTab } from "../browser/BrowserTab";
import { browsable } from "../browser/urls";
import { useTargetCounts } from "./counts";
import { AgentTab } from "./AgentTab";
import { ChangesTab } from "./ChangesTab";
import { FilePreview } from "./FilePreview";
import { FilesTab } from "./FilesTab";
import { PanelTerminal } from "./PanelTerminal";
import { SideChatTab, sideChatShortcut } from "./SideChatTab";
import { TasksBadge, TasksTab } from "../tasks/TasksTab";

type Tab = ItemKind;

/** How Shift is written before a shortcut's key on this OS (keyboard glyphs, not language). */
const SHIFT = isMac ? "⇧" : "Shift+";

/** Each item's key and whether it takes Shift; Agent and Background tasks have no shortcut. */
const KEYS: Partial<Record<Tab, { key: string; shift: boolean }>> = {
  changes: { key: "d", shift: true },
  browser: { key: "b", shift: true },
  files: { key: "f", shift: true },
  terminal: { key: "j", shift: false },
  sidechat: { key: ";", shift: false },
};

/** A shortcut as written on this OS: ⇧⌘D on macOS, Ctrl+Shift+D elsewhere. */
function shortcutLabel(tab: Tab): string | null {
  const k = KEYS[tab];
  if (!k) return null;
  const key = k.key.toUpperCase();
  if (!k.shift) return modLabel + key;
  return isMac ? SHIFT + modLabel + key : modLabel + SHIFT + key;
}

/** Signs before the line counts: punctuation, not translatable strings. */
const PLUS = "+";
const MINUS = "−";

/** How long the closing slide lasts before the content leaves (the 250ms transition, plus slack). */
const SLIDE_MS = 300;

/** Each tab kind's icon. */
const ICONS: Record<PanelTab["kind"], LucideIcon | typeof TerminalIcon> = {
  changes: FileDiffIcon,
  browser: GlobeIcon,
  files: FolderIcon,
  terminal: TerminalIcon,
  agent: BotIcon,
  sidechat: MessagesSquareIcon,
  tasks: ActivityIcon,
  preview: FileIcon,
  menu: LayoutListIcon,
};

/** The menu items, top to bottom; `BELOW` follows them below a divider. */
const ITEMS: Tab[] = ["changes", "browser", "files", "terminal", "agent"];

/** The items below the divider. */
const BELOW: Tab[] = ["sidechat", "tasks"];

/** How far an arrow key moves the panel's edge. */
const KEY_STEP = 16;

/** Re-renders on window resizes (the width's upper bound is half the window). */
function subscribeResize(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

/** The window's width now, kept current. */
function useWindowWidth(): number {
  return useSyncExternalStore(subscribeResize, () => window.innerWidth);
}

/**
 * The 6px handle on the panel's left edge: drag it, double-click it for the
 * default width, or focus it and use ← / → (it is a `separator`).
 */
function ResizeHandle({ width, max }: { width: number; max: number }) {
  const { t } = useTranslation();
  const { setWidth, reset, setResizing, resizing } = usePanel();

  /** Follows the pointer on the window until the button is released. */
  function start(e: ReactMouseEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const [x0, w0] = [e.clientX, width];
    setResizing(true);
    // The edge is on the left: moving left widens the panel.
    const move = (m: MouseEvent) => setWidth(clampWidth(w0 + x0 - m.clientX, window.innerWidth));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setResizing(false);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  /** ← widens, → narrows. */
  function step(e: ReactKeyboardEvent) {
    const d = e.key === "ArrowLeft" ? KEY_STEP : e.key === "ArrowRight" ? -KEY_STEP : 0;
    if (!d) return;
    e.preventDefault();
    setWidth(clampWidth(width + d, window.innerWidth));
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("changes.resizePanel")}
      aria-valuenow={width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={max}
      tabIndex={0}
      onMouseDown={start}
      onDoubleClick={reset}
      onKeyDown={step}
      className="group absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize outline-none"
    >
      {/* The hairline over the panel's border: shown on hover, while dragging, and on keyboard focus. */}
      <div
        className={cn(
          "h-full w-px bg-transparent group-hover:bg-muted-foreground/60 group-focus-visible:bg-attention",
          resizing && "bg-muted-foreground/60",
        )}
      />
    </div>
  );
}

/** The panel at its chosen width; nothing while it is closed or no project is open. */
export function RightPanel() {
  const open = useApp((s) => s.rightPanel && s.activeProject !== null);
  const tab = useApp(activeTab);
  const openItem = useApp((s) => s.openPanelItem);
  const target = useApp(useShallow(panelTarget));
  const counts = useTargetCounts(target);
  const max = clampWidth(Infinity, useWindowWidth());
  const width = Math.min(
    usePanel((s) => s.width),
    max,
  );
  const resizing = usePanel((s) => s.resizing);
  usePanelShortcuts();
  // The content stays while the panel slides shut, then leaves (so no hidden terminal runs).
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  useEffect(() => {
    if (open) return;
    const id = setTimeout(() => setShown(false), SLIDE_MS);
    return () => clearTimeout(id);
  }, [open]);

  return (
    // Slides like the left sidebar: the width animates, the content inside keeps its width
    // (no reflow). While the edge is dragged there is no transition: the edge follows the pointer.
    <aside
      inert={!open}
      style={{ width: open ? width : 0 }}
      className={cn(
        "relative flex-none overflow-hidden border-l border-border bg-card transition-[width] duration-[250ms] motion-reduce:transition-none",
        !open && "border-l-0",
        resizing && "transition-none",
      )}
    >
      {open && <ResizeHandle width={width} max={max} />}
      {shown && (
        <div data-panel-content className="flex h-full flex-col" style={{ width }}>
          <TabRow />
          {tab.kind === "menu" ? (
            // Centred in the panel, at a readable width.
            <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto p-3">
              <nav className="flex w-full max-w-[280px] flex-col gap-px">
                {[...ITEMS, ...BELOW].map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => openItem(k)}
                    className={cn(
                      "flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                      // The divider above Side chat, as in the + card.
                      k === "sidechat" && "mt-1 border-t border-border pt-2",
                    )}
                  >
                    <ItemRow kind={k} counts={counts} size={14} />
                  </button>
                ))}
              </nav>
            </div>
          ) : tab.kind === "preview" ? (
            // Keyed, so another file starts from "loading" instead of the last one's text.
            <FilePreview
              key={`${targetKey(tab.target)}:${tab.path}`}
              target={tab.target}
              path={tab.path}
            />
          ) : tab.kind === "agent" ? (
            <AgentTab />
          ) : tab.kind === "changes" ? (
            <ChangesTab />
          ) : tab.kind === "browser" ? (
            // Not keyed: the one native webview stays and loads the tab it is given.
            <BrowserTab tab={tab} />
          ) : tab.kind === "terminal" ? (
            <PanelTerminal key={tab.id} tabId={tab.id} />
          ) : tab.kind === "sidechat" ? (
            <SideChatTab />
          ) : tab.kind === "tasks" ? (
            <TasksTab />
          ) : (
            <FilesTab />
          )}
        </div>
      )}
    </aside>
  );
}

/** One menu item's insides: its icon, name, extra info (Changes' line counts, the
 * Background tasks badge) and shortcut. */
function ItemRow({
  kind,
  counts,
  size,
}: {
  kind: Tab;
  counts: ReturnType<typeof useTargetCounts>;
  size: number;
}) {
  const { t } = useTranslation();
  const Icon = ICONS[kind];
  const shortcut = shortcutLabel(kind);
  return (
    <>
      <Icon aria-hidden width={size} height={size} className="flex-none" />
      <span>{t(`changes.${kind}`)}</span>
      {kind === "changes" && counts && counts.added + counts.removed > 0 && (
        <span className="font-mono text-[0.9em]">
          <span className="text-green">{PLUS + counts.added}</span>{" "}
          <span className="text-red">{MINUS + counts.removed}</span>
        </span>
      )}
      {kind === "tasks" && <TasksBadge />}
      {shortcut && (
        <span className="ml-auto pl-4 font-mono text-[0.85em] text-faint">{shortcut}</span>
      )}
    </>
  );
}

/** A tab's label: a file's name, a page's title (else its host and port), or the item's name. */
function useLabel(tab: PanelTab): { label: string; full: string } {
  const { t } = useTranslation();
  const host = useApp((s) => {
    if (tab.kind !== "browser") return null;
    const url = shownAddress(s, s.activeProject ?? "", tab.url);
    const ok = url && browsable(url);
    return ok ? new URL(ok).host : null;
  });
  if (tab.kind === "preview")
    return { label: tab.path.split("/").pop() ?? tab.path, full: tab.path };
  if (tab.kind === "menu") return { label: t("changes.newTab"), full: t("changes.newTab") };
  const label = (tab.kind === "browser" && (tab.title || host)) || t(`changes.${tab.kind}`);
  return { label, full: label };
}

/** One tab: click shows it, × or a middle click closes it (× shows on the active one and on hover). */
function TabButton({ tab, active }: { tab: PanelTab; active: boolean }) {
  const { t } = useTranslation();
  const { label, full } = useLabel(tab);
  const Icon = ICONS[tab.kind];
  const { selectPanelTab, closePanelTab } = useApp.getState();
  return (
    <div
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={() => selectPanelTab(tab.id)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        selectPanelTab(tab.id);
      }}
      // A middle press would start the browser's autoscroll; its click closes the tab.
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      onAuxClick={(e) => e.button === 1 && closePanelTab(tab.id)}
      className={cn(
        "group flex h-7 max-w-[160px] flex-none cursor-default items-center gap-1.5 rounded-[7px] pr-1 pl-2 text-[12px]",
        active
          ? "bg-muted text-foreground"
          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
      )}
    >
      <Icon aria-hidden width={13} height={13} className="flex-none text-faint" />
      <span className="min-w-0 truncate" title={full}>
        {label}
      </span>
      {tab.kind === "tasks" && <TasksBadge />}
      <button
        type="button"
        aria-label={t("changes.closeTab", { name: label })}
        onClick={(e) => {
          e.stopPropagation();
          closePanelTab(tab.id);
        }}
        className={cn(
          "grid h-4 w-4 flex-none place-items-center rounded text-faint hover:bg-muted hover:text-foreground focus-visible:opacity-100",
          !active && "opacity-0 group-hover:opacity-100",
        )}
      >
        <XIcon aria-hidden size={11} />
      </button>
    </div>
  );
}

/** The active project's tabs, scrolling sideways when they overflow, and +. */
function TabRow() {
  const { t } = useTranslation();
  const { tabs, active } = useApp((s) => tabsOf(s, s.activeProject));
  const openItem = useApp((s) => s.openPanelItem);
  const counts = useTargetCounts(useApp(useShallow(panelTarget)));
  return (
    // 46px like the chat header; the right end leaves room for the fixed panel button.
    <div className="flex h-[46px] flex-none items-center gap-px border-b border-border pr-11 pl-1.5">
      <div
        role="tablist"
        aria-label={t("changes.tabs")}
        className="flex min-w-0 items-center gap-px overflow-x-auto [scrollbar-width:none]"
      >
        {tabs.map((tab) => (
          <TabButton key={tab.id} tab={tab} active={tab.id === active} />
        ))}
      </div>
      {/* The small card of items; a pick opens it in a new tab. (A title, not a Tip: a
          tooltip over the Browser's webview would hide the page; the menu hides the webview.) */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t("changes.newTab")}
            title={t("changes.newTab")}
            className="grid h-7 w-7 flex-none place-items-center rounded-[7px] text-faint hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground"
          >
            <PlusIcon aria-hidden size={14} />
          </button>
        </DropdownMenuTrigger>
        {/* Sized like Claude's: about 260px wide, 32px rows, 14px text, 17px icons. */}
        <DropdownMenuContent align="start" className="min-w-[260px] rounded-2xl p-2">
          {ITEMS.map((k) => (
            <DropdownMenuItem
              key={k}
              onSelect={() => openItem(k)}
              className="h-8 gap-3 rounded-lg px-2.5 text-[14px]"
            >
              <ItemRow kind={k} counts={counts} size={17} />
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          {BELOW.map((k) => (
            <DropdownMenuItem
              key={k}
              onSelect={() => openItem(k)}
              className="h-8 gap-3 rounded-lg px-2.5 text-[14px]"
            >
              <ItemRow kind={k} counts={counts} size={17} />
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/**
 * The item shortcuts (⇧⌘D, ⇧⌘B, ⇧⌘F, ⌘J, ⌘;; Ctrl on Windows and Linux): open
 * the panel on a tab of that item (an open one, else a new one), or close it
 * when that item's tab is already shown (⌘; moves focus instead).
 */
function usePanelShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!modHeld(e) || e.altKey) return;
      // A punctuation key takes Shift on some layouts (";" on Spanish ones), so Shift is
      // only checked for letters.
      const tab = (Object.keys(KEYS) as Tab[]).find(
        (k) =>
          KEYS[k]!.key === e.key.toLowerCase() &&
          (KEYS[k]!.shift === e.shiftKey || !/[a-z]/.test(KEYS[k]!.key)),
      );
      if (!tab || useApp.getState().activeProject === null) return;
      // Ctrl+J is a terminal's own key outside macOS; ⌘J never reaches a shell.
      if (!isMac && (e.target as Element | null)?.closest?.(".xterm")) return;
      e.preventDefault();
      if (tab === "sidechat") sideChatShortcut();
      else useApp.getState().panelShortcut(tab);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}

/** Shows or hides the right panel; sits right after the Chat/Terminal switch. */
export function PanelToggle() {
  const { t } = useTranslation();
  const open = useApp((s) => s.rightPanel);
  const toggle = useApp((s) => s.toggleRightPanel);
  const hasProject = useApp((s) => s.activeProject !== null);
  if (!hasProject) return null;
  // The mirror of the sidebar's button (SidebarToggle): same box, same icon family.
  return (
    <Tip label={t("changes.togglePanel")}>
      <button
        type="button"
        aria-label={t("changes.togglePanel")}
        aria-pressed={open}
        onClick={toggle}
        className={cn(
          "grid h-7 w-7 flex-none place-items-center rounded-md hover:bg-muted hover:text-foreground max-sm:hidden",
          open ? "text-foreground" : "text-muted-foreground",
        )}
      >
        <PanelRightIcon aria-hidden size={16} />
      </button>
    </Tip>
  );
}
