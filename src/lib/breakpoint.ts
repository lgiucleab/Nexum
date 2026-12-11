/**
 * The window's width class: phone under 640 px, tablet from 640 to 1024 px,
 * desktop above. The edges match Tailwind's `sm` and `lg`, so components can
 * use `max-sm:` / `max-lg:` classes for the same breakpoints.
 */
import { useSyncExternalStore } from "react";

/** A width class. */
export type Breakpoint = "phone" | "tablet" | "desktop";

// .98 keeps fractional widths (zoomed windows) on the same side as Tailwind's `width < 40rem`.
const PHONE = "(max-width: 639.98px)";
const TABLET = "(max-width: 1023.98px)";

/** The width class now. */
function breakpoint(): Breakpoint {
  if (window.matchMedia(PHONE).matches) return "phone";
  return window.matchMedia(TABLET).matches ? "tablet" : "desktop";
}

/** Calls `onChange` whenever either edge is crossed; returns the unsubscribe. */
function subscribe(onChange: () => void) {
  const lists = [PHONE, TABLET].map((q) => window.matchMedia(q));
  lists.forEach((l) => l.addEventListener("change", onChange));
  return () => lists.forEach((l) => l.removeEventListener("change", onChange));
}

/** The window's width class, re-rendering when it changes. */
export function useBreakpoint(): Breakpoint {
  return useSyncExternalStore(subscribe, breakpoint);
}
