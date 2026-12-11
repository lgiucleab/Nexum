/**
 * Tooltip primitive in Nexum's colors, following shadcn/ui's tooltip (Radix
 * underneath). `Tip` is the one-line form used across the app.
 */
import * as T from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";

/** Wraps the app once so tooltips share their open delay. */
export const TooltipProvider = T.Provider;

/** Shows `label` when `children` (a single focusable element) is hovered or focused. */
export function Tip({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <T.Root delayDuration={300}>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content
          sideOffset={6}
          className="z-50 rounded-md border border-border bg-popover px-2 py-1 text-[11.5px] text-popover-foreground shadow-[0_4px_16px_rgba(0,0,0,0.3)]"
        >
          {label}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}
