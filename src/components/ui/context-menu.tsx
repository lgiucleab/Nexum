/**
 * Context (right-click) menu primitive in Nexum's colors, following shadcn/ui's
 * context menu and styled like `dropdown-menu.tsx` (Radix underneath).
 */
import { ContextMenu as M } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "../../lib/cn";

/** The menu root. */
export const ContextMenu = M.Root;
/** The area that opens the menu on right-click (use `asChild`). */
export const ContextMenuTrigger = M.Trigger;

/** The floating list of items. */
export function ContextMenuContent({ className, ...props }: ComponentProps<typeof M.Content>) {
  return (
    <M.Portal>
      <M.Content
        className={cn(
          "z-50 min-w-[160px] rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-[0_8px_30px_rgba(0,0,0,0.35)]",
          className,
        )}
        {...props}
      />
    </M.Portal>
  );
}

/** One choice; `data-[highlighted]` marks keyboard and hover focus. */
export function ContextMenuItem({ className, ...props }: ComponentProps<typeof M.Item>) {
  return (
    <M.Item
      className={cn(
        "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-[12px] outline-none",
        "data-[disabled]:opacity-40 data-[highlighted]:bg-accent",
        className,
      )}
      {...props}
    />
  );
}
