/**
 * The right panel beside the pane grid: a vertical menu (Changes, Browser,
 * Files, Terminal, Agent) with each item's info and shortcut, the open item (or a
 * file preview) below it, the item shortcuts, and the button that shows or
 * hides the panel.
 */
import {
  BotIcon,
  FileDiffIcon,
  FolderIcon,
  GlobeIcon,
  PanelRightIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { TerminalIcon } from "../../components/icons";
import { Tip } from "../../components/ui/tooltip";
import { cn } from "../../lib/cn";
import { isMac, modHeld, modLabel } from "../../lib/platform";
import { panelTarget, targetKey, useApp, type State } from "../../stores/app";
import { BrowserTab } from "../browser/BrowserTab";
import { useTargetCounts } from "./counts";
import { AgentTab } from "./AgentTab";
import { ChangesTab } from "./ChangesTab";
import { FilePreview } from "./FilePreview";
import { FilesTab } from "./FilesTab";
import { PanelTerminal } from "./PanelTerminal";

type Tab = State["rightTab"];

/** How Shift is written before a shortcut's key on this OS (keyboard glyphs, not language). */
const SHIFT = isMac ? "⇧" : "Shift+";

/** Each item's key and whether it takes Shift; Agent has no shortcut. */
const KEYS: Partial<Record<Tab, { key: string; shift: boolean }>> = {
  changes: { key: "d", shift: true },
  browser: { key: "b", shift: true },
  files: { key: "f", shift: true },
  terminal: { key: "j", shift: false },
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

/** The menu items, top to bottom, with their icons. */
/** How long the closing slide lasts before the content leaves (the 250ms transition, plus slack). */
const SLIDE_MS = 300;

const ITEMS: [Tab, LucideIcon | typeof TerminalIcon][] = [
  ["changes", FileDiffIcon],
  ["browser", GlobeIcon],
  ["files", FolderIcon],
  ["terminal", TerminalIcon],
  ["agent", BotIcon],
];

/** The 300px panel; nothing while it is closed or no project is open. */
export function RightPanel() {
  const { t } = useTranslation();
  const open = useApp((s) => s.rightPanel && s.activeProject !== null);
  const tab = useApp((s) => s.rightTab);
  const preview = useApp((s) => s.preview);
  const setTab = useApp((s) => s.setRightTab);
  const target = useApp(useShallow(panelTarget));
  const counts = useTargetCounts(target);
  usePanelShortcuts();
  // The content stays while the panel slides shut, then leaves (so no hidden terminal runs).
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  useEffect(() => {
    if (open) return;
    const id = setTimeout(() => setShown(false), SLIDE_MS);
    return () => clearTimeout(id);
  }, [open]);

  /** The extra info at the right of an item's label. */
  const info = (k: Tab): ReactNode =>
    k === "changes" && counts && counts.added + counts.removed > 0 ? (
      <span className="font-mono text-[11.5px]">
        <span className="text-green">{PLUS + counts.added}</span>{" "}
        <span className="text-red">{MINUS + counts.removed}</span>
      </span>
    ) : null;

  return (
    // Slides like the left sidebar: the width animates, the 300px content inside does not reflow.
    <aside
      inert={!open}
      className={cn(
        "flex-none overflow-hidden border-l border-border bg-card transition-[width] duration-[250ms] motion-reduce:transition-none",
        open ? "w-[300px]" : "w-0 border-l-0",
      )}
    >
      {shown && (
        <div className="flex h-full w-[300px] flex-col">
          <nav className="flex flex-col gap-px border-b border-border p-1.5">
            {ITEMS.map(([k, Icon]) => {
              const on = tab === k && !preview;
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setTab(k)}
                  className={cn(
                    "flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px]",
                    on
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                >
                  <Icon aria-hidden width={14} height={14} className="flex-none" />
                  <span>{t(`changes.${k}`)}</span>
                  {info(k)}
                  {shortcutLabel(k) && (
                    <span className="ml-auto font-mono text-[11px] text-faint">
                      {shortcutLabel(k)}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
          {preview ? (
            // Keyed, so another file starts from "loading" instead of the last one's text.
            <FilePreview
              key={`${targetKey(preview.target)}:${preview.path}`}
              target={preview.target}
              path={preview.path}
            />
          ) : tab === "agent" ? (
            <AgentTab />
          ) : tab === "changes" ? (
            <ChangesTab />
          ) : tab === "browser" ? (
            <BrowserTab />
          ) : tab === "terminal" ? (
            <PanelTerminal />
          ) : (
            <FilesTab />
          )}
        </div>
      )}
    </aside>
  );
}

/**
 * The item shortcuts (⇧⌘D, ⇧⌘B, ⇧⌘F, ⌘J; Ctrl on Windows and Linux): open the
 * panel on the item, or close it when that item is already shown.
 */
function usePanelShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!modHeld(e) || e.altKey) return;
      const tab = (Object.keys(KEYS) as Tab[]).find(
        (k) => KEYS[k]!.key === e.key.toLowerCase() && KEYS[k]!.shift === e.shiftKey,
      );
      if (!tab || useApp.getState().activeProject === null) return;
      // Ctrl+J is a terminal's own key outside macOS; ⌘J never reaches a shell.
      if (!isMac && (e.target as Element | null)?.closest?.(".xterm")) return;
      e.preventDefault();
      useApp.getState().panelShortcut(tab);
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
