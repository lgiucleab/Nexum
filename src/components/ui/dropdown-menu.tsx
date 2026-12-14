/**
 * Dropdown menu primitive in Nexum's colors, following shadcn/ui's dropdown
 * menu (Radix underneath, for keyboard navigation and positioning).
 */
import { DropdownMenu as M } from "radix-ui";
import { ChevronRightIcon } from "lucide-react";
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
          "z-50 min-w-[200px] rounded-[10px] border border-border bg-popover p-1 text-popover-foreground shadow-[0_8px_30px_rgba(0,0,0,0.35)]",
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
        "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] outline-none [&_svg]:size-[15px] [&_svg]:flex-none [&_svg]:text-muted-foreground",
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

/** The key hint at the right end of an item ("P", "⌘,"). */
export function DropdownMenuShortcut({ className, ...props }: ComponentProps<"span">) {
  return (
    <span className={cn("ml-auto pl-4 font-mono text-[11.5px] text-faint", className)} {...props} />
  );
}

/** A submenu root. */
export const DropdownMenuSub = M.Sub;

/** The item that opens a submenu, with a chevron at its right end. */
export function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof M.SubTrigger>) {
  return (
    <M.SubTrigger
      className={cn(
        "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] outline-none [&_svg]:size-[15px] [&_svg]:flex-none [&_svg]:text-muted-foreground",
        "data-[disabled]:opacity-40 data-[highlighted]:bg-accent data-[state=open]:bg-accent",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon aria-hidden className="ml-auto" />
    </M.SubTrigger>
  );
}

/** A submenu's floating list. */
export function DropdownMenuSubContent({
  className,
  ...props
}: ComponentProps<typeof M.SubContent>) {
  return (
    <M.Portal>
      <M.SubContent
        className={cn(
          "z-50 max-h-[60vh] min-w-[180px] overflow-y-auto rounded-[10px] border border-border bg-popover p-1 text-popover-foreground shadow-[0_8px_30px_rgba(0,0,0,0.35)]",
          className,
        )}
        {...props}
      />
    </M.Portal>
  );
}
