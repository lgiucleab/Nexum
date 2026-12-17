/**
 * Dropdown menu primitive on HeroUI v3's Dropdown (React Aria Menu underneath: keyboard
 * navigation, typeahead, positioning, and it works inside HeroUI modals). Keeps the app's
 * shadcn-style API: `DropdownMenu`, `DropdownMenuTrigger` (`asChild` wraps your own button),
 * `DropdownMenuContent` with items, labels, separators and submenus.
 */
import { Dropdown, Header, Separator } from "@heroui/react";
import { Pressable } from "react-aria-components";
import {
  Children,
  isValidElement,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { cn } from "../../lib/cn";

/** The menu root; `open` / `onOpenChange` control it when given. */
export function DropdownMenu({
  open,
  onOpenChange,
  children,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Dropdown isOpen={open} onOpenChange={onOpenChange}>
      {children}
    </Dropdown>
  );
}

/** The element that opens the menu; with `asChild` the child (a button) is the trigger. */
export function DropdownMenuTrigger({
  asChild,
  children,
  className,
  ...props
}: Omit<ComponentProps<"button">, "onClick"> & { asChild?: boolean }) {
  if (asChild)
    return <Pressable>{children as ComponentProps<typeof Pressable>["children"]}</Pressable>;
  return (
    <Dropdown.Trigger className={className} aria-label={props["aria-label"]}>
      {children}
    </Dropdown.Trigger>
  );
}

/** Radix-style side and align, as a React Aria placement. */
function placement(side: "top" | "bottom" | "left" | "right", align?: "start" | "center" | "end") {
  return (align && align !== "center" ? `${side} ${align}` : side) as ComponentProps<
    typeof Dropdown.Popover
  >["placement"];
}

/** The floating list of items; `footer` sits under the list (non-item content). */
export function DropdownMenuContent({
  className,
  side = "bottom",
  align,
  footer,
  children,
}: {
  className?: string;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dropdown.Popover
      placement={placement(side, align)}
      className={cn("min-w-[200px] text-overlay-foreground", className)}
    >
      <Dropdown.Menu className="max-h-[70vh] overflow-y-auto">{children}</Dropdown.Menu>
      {footer}
    </Dropdown.Popover>
  );
}

/** Plain text of a node, for typeahead and the item's accessible text. */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

/** One choice. */
export function DropdownMenuItem({
  className,
  onSelect,
  disabled,
  children,
}: {
  className?: string;
  onSelect?: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Dropdown.Item
      onAction={onSelect}
      isDisabled={disabled}
      textValue={textOf(children).trim() || undefined}
      className={cn("gap-2 [&_svg]:size-[15px] [&_svg]:flex-none [&_svg]:text-muted", className)}
    >
      {children}
    </Dropdown.Item>
  );
}

/** A small heading inside the menu. */
export function DropdownMenuLabel({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <Dropdown.Section aria-label={textOf(children)}>
      <Header className={cn("px-2 py-1 text-[12px] text-faint", className)}>{children}</Header>
    </Dropdown.Section>
  );
}

/** A thin line between groups of items. */
export function DropdownMenuSeparator({ className }: { className?: string }) {
  return <Separator className={cn("my-1", className)} />;
}

/** The key hint at the right end of an item ("P", "⌘,"). */
export function DropdownMenuShortcut({ className, ...props }: ComponentProps<"span">) {
  return (
    <span className={cn("ml-auto pl-4 font-mono text-[12.5px] text-faint", className)} {...props} />
  );
}

/** A submenu: its trigger item, then its content. */
export function DropdownMenuSub({ children }: { children: ReactNode }) {
  const [trigger, content] = Children.toArray(children) as ReactElement[];
  return (
    <Dropdown.SubmenuTrigger>
      {trigger}
      {content}
    </Dropdown.SubmenuTrigger>
  );
}

/** The item that opens a submenu, with a chevron at its right end. */
export function DropdownMenuSubTrigger({
  className,
  disabled,
  children,
}: {
  className?: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Dropdown.Item
      isDisabled={disabled}
      textValue={textOf(children).trim() || undefined}
      className={cn("gap-2 [&_svg]:size-[15px] [&_svg]:flex-none [&_svg]:text-muted", className)}
    >
      {children}
      <Dropdown.SubmenuIndicator />
    </Dropdown.Item>
  );
}

/** A submenu's floating list. */
export function DropdownMenuSubContent({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <Dropdown.Popover className={cn("min-w-[180px]", className)}>
      <Dropdown.Menu className="max-h-[60vh] overflow-y-auto">{children}</Dropdown.Menu>
    </Dropdown.Popover>
  );
}
