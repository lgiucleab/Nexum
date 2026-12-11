/**
 * Dropdown menu primitive in Nexum's colors, following shadcn/ui's dropdown
 * menu (Radix underneath, for keyboard navigation and positioning).
 */
import * as M from "@radix-ui/react-dropdown-menu";
import type { ComponentProps } from "react";
import { cn } from "../../lib/cn";

/** The menu root. */
export const DropdownMenu = M.Root;
/** The element that opens the menu (use `asChild` with a button). */
export const DropdownMenuTrigger = M.Trigger;

/** The floating list of items. */
export function DropdownMenuContent({
  className,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof M.Content>) {
  return (
    <M.Portal>
      <M.Content
        sideOffset={sideOffset}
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
export function DropdownMenuItem({ className, ...props }: ComponentProps<typeof M.Item>) {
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

/** A small heading inside the menu. */
export function DropdownMenuLabel({ className, ...props }: ComponentProps<typeof M.Label>) {
  return <M.Label className={cn("px-2 py-1 text-[11px] text-faint", className)} {...props} />;
}

/** A thin line between groups of items. */
export function DropdownMenuSeparator({ className, ...props }: ComponentProps<typeof M.Separator>) {
  return <M.Separator className={cn("my-1 h-px bg-border", className)} {...props} />;
}
