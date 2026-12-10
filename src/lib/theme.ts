/**
 * The interface theme: dark (the default), light, or matching the system. The
 * choice stays on this device (localStorage, not synced). CSS switches on
 * `<html data-theme>`; the terminal and the code editor, which draw their own
 * colors, listen with `onThemeChange`.
 */
import { useSyncExternalStore } from "react";

/** What the user picked. */
export type ThemePref = "dark" | "light" | "system";
/** What is shown. */
export type Theme = "dark" | "light";

const STORAGE_KEY = "nexum.theme";
const listeners = new Set<(theme: Theme) => void>();
let watching: MediaQueryList | null = null;

/** The saved choice; dark when nothing was picked. */
export function themePref(): ThemePref {
  const saved = localStorage.getItem(STORAGE_KEY);
  return saved === "light" || saved === "system" ? saved : "dark";
}

/** The theme shown now. */
export function currentTheme(): Theme {
  const pref = themePref();
  if (pref !== "system") return pref;
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

/** Applies the saved choice to the page and tells listeners. Run once at start-up. */
export function applyTheme() {
  const theme = currentTheme();
  document.documentElement.dataset.theme = theme;
  listeners.forEach((l) => l(theme));
  // Only "Match system" follows the system's changes while the app runs.
  watching?.removeEventListener("change", applyTheme);
  watching = null;
  if (themePref() === "system") {
    watching = window.matchMedia("(prefers-color-scheme: light)");
    watching.addEventListener("change", applyTheme);
  }
}

/** Saves and applies a choice. */
export function setTheme(pref: ThemePref) {
  localStorage.setItem(STORAGE_KEY, pref);
  applyTheme();
}

/** Calls `fn` with each new theme; returns the unsubscribe. */
export function onThemeChange(fn: (theme: Theme) => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** The saved choice, re-rendering when it changes (for the settings menu). */
export function useThemePref(): ThemePref {
  return useSyncExternalStore(onThemeChange, themePref);
}

/** xterm.js colors for a theme. */
export function xtermTheme(theme: Theme) {
  return theme === "light"
    ? {
        background: "#fafafa",
        foreground: "#27272a",
        cursor: "#5f5f68",
        selectionBackground: "#d4d4d8",
      }
    : { background: "#0b0b0c", foreground: "#d4d4d8", cursor: "#9a9aa2" };
}
