/**
 * The code editor "Open in…" uses. The choice stays on this device
 * (localStorage, not synced), like the theme.
 */
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "nexum.editor";
const listeners = new Set<() => void>();

/** The saved editor id, or null when none was picked. */
export function editorPref(): string | null {
  return localStorage.getItem(STORAGE_KEY);
}

/** Saves the choice and tells the components showing it. */
export function setEditorPref(id: string) {
  localStorage.setItem(STORAGE_KEY, id);
  listeners.forEach((l) => l());
}

/** The saved editor id, re-rendering when it changes. */
export function useEditorPref(): string | null {
  return useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  }, editorPref);
}
