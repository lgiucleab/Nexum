/**
 * The right panel's width, set by dragging its left edge. It stays on this
 * device (localStorage under `nexum.rightPanelWidth`, like the sidebar's
 * state); `resizing` is true while a drag is under way.
 */
import { create } from "zustand";

const KEY = "nexum.rightPanelWidth";
/** The width the panel starts at, and what a double-click on its edge resets to. */
export const DEFAULT_WIDTH = 300;
export const MIN_WIDTH = 260;
export const MAX_WIDTH = 720;

/** `width` (px) within the bounds for a window `windowWidth` wide: at most half of it. */
export function clampWidth(width: number, windowWidth: number): number {
  const max = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, windowWidth / 2));
  return Math.round(Math.min(Math.max(width, MIN_WIDTH), max));
}

/** The stored width, or the default when none (or nonsense) is stored. */
function stored(): number {
  const n = Number(localStorage.getItem(KEY));
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_WIDTH;
}

/** The panel's width, whether it is being dragged, and their setters. */
export const usePanel = create<{
  width: number;
  resizing: boolean;
  /** Sets and remembers the width (already clamped by the caller). */
  setWidth(width: number): void;
  /** Back to the default width. */
  reset(): void;
  setResizing(resizing: boolean): void;
}>((set) => ({
  width: stored(),
  resizing: false,
  setWidth(width) {
    localStorage.setItem(KEY, String(width));
    set({ width });
  },
  reset() {
    localStorage.removeItem(KEY);
    set({ width: DEFAULT_WIDTH });
  },
  setResizing(resizing) {
    set({ resizing });
  },
}));
