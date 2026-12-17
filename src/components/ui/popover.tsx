/**
 * Popover primitive on HeroUI v3's Popover (React Aria underneath: positioning, focus,
 * dismissal, and it works inside HeroUI modals). Keeps the app's API: `Popover` with
 * `open` / `onOpenChange`, `PopoverTrigger asChild` around your button, `PopoverContent`.
 */
import { Popover as HeroPopover } from "@heroui/react";
import { Pressable } from "react-aria-components";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The popover root. */
function Popover({
  open,
  onOpenChange,
  children,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <HeroPopover isOpen={open} onOpenChange={onOpenChange}>
      {children}
    </HeroPopover>
  );
}

/** The button that opens it; `asChild` makes your own button the trigger. */
function PopoverTrigger({ children }: { asChild?: boolean; children: ReactNode }) {
  return <Pressable>{children as ComponentProps<typeof Pressable>["children"]}</Pressable>;
}

/** The floating panel, placed by Radix-style `side` and `align`. */
function PopoverContent({
  className,
  side = "bottom",
  align,
  onKeyDown,
  children,
}: {
  className?: string;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  onKeyDown?: (e: { key: string; preventDefault(): void }) => void;
  children: ReactNode;
}) {
  const placement = (align && align !== "center" ? `${side} ${align}` : side) as ComponentProps<
    typeof HeroPopover.Content
  >["placement"];
  return (
    <HeroPopover.Content placement={placement} className={cn("w-72", className)}>
      <HeroPopover.Dialog className="p-0 outline-none">
        <div
          // Keys go to the dialog (it holds focus), above this wrapper, so listen there.
          ref={(el) => {
            const dialog = el?.closest<HTMLElement>("[role=dialog]");
            if (!dialog || !onKeyDown) return;
            const handler = (e: globalThis.KeyboardEvent) => onKeyDown(e);
            dialog.addEventListener("keydown", handler);
            return () => dialog.removeEventListener("keydown", handler);
          }}
        >
          {children}
        </div>
      </HeroPopover.Dialog>
    </HeroPopover.Content>
  );
}

export { Popover, PopoverTrigger, PopoverContent };
