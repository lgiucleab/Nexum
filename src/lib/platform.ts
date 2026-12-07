/** What the window needs to know about the OS it runs on. */

/** True on macOS, where shortcuts use ⌘ and the title bar overlays the window. */
export const isMac = /Mac/.test(navigator.userAgent);

/** True on Windows (PowerShell commands, `%APPDATA%` paths). */
export const isWindows = /Windows/.test(navigator.userAgent);

/** How the shortcut modifier is written on this OS (keyboard glyphs, not language). */
export const modLabel = isMac ? "⌘" : "Ctrl+";

/** True when the shortcut modifier (⌘ on macOS, Ctrl elsewhere) is held. */
export const modHeld = (e: KeyboardEvent) => (isMac ? e.metaKey : e.ctrlKey);

/** The search shortcut as written on this OS. */
export const searchShortcut = modLabel + "K";
