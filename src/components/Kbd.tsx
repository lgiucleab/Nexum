/** A keyboard shortcut hint, e.g. ⌘1. */
import type { ReactNode } from "react";

/** Small bordered mono text for a shortcut. */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-line2 px-1 font-mono text-[10px] text-faint">
      {children}
    </kbd>
  );
}
