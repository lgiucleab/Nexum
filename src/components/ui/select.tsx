/**
 * Select primitive on HeroUI v3's Select (React Aria underneath, so it works inside HeroUI
 * modals). Keeps the app's API: `Select` with `value` / `onValueChange`, then `SelectTrigger`
 * (holding `SelectValue`), `SelectContent` and `SelectItem`s.
 */
import { ListBox, Select as HeroSelect } from "@heroui/react";
import { useId, type ReactNode } from "react";
import { cn } from "../../lib/cn";

/** The select root; its value is a string key. */
function Select({
  value,
  onValueChange,
  disabled,
  children,
}: {
  value?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <HeroSelect
      value={value ?? null}
      onChange={(k) => k != null && onValueChange?.(String(k))}
      isDisabled={disabled}
    >
      {children}
    </HeroSelect>
  );
}

/** The button showing the current value; "sm" is the compact size used in rows. */
function SelectTrigger({
  className,
  size = "default",
  children,
  "aria-label": ariaLabel,
}: {
  className?: string;
  size?: "sm" | "default";
  children: ReactNode;
  "aria-label"?: string;
}) {
  const labelId = useId();
  return (
    <HeroSelect.Trigger
      // React Aria names the button after its value; a given label names it instead.
      aria-labelledby={ariaLabel ? labelId : undefined}
      className={cn(size === "sm" ? "h-8 min-h-8 text-[13px]" : "h-9", className)}
    >
      {ariaLabel && (
        <span id={labelId} hidden>
          {ariaLabel}
        </span>
      )}
      {children}
      <HeroSelect.Indicator />
    </HeroSelect.Trigger>
  );
}

/** The selected item's text. */
function SelectValue() {
  return <HeroSelect.Value />;
}

/** The popover list of items. */
function SelectContent({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <HeroSelect.Popover className={className}>
      <ListBox>{children}</ListBox>
    </HeroSelect.Popover>
  );
}

/** One choice; plain-text children also name it for typeahead and screen readers. */
function SelectItem({
  value,
  disabled,
  children,
}: {
  value: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <ListBox.Item
      id={value}
      isDisabled={disabled}
      textValue={typeof children === "string" ? children : undefined}
    >
      {children}
      <ListBox.ItemIndicator />
    </ListBox.Item>
  );
}

export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue };
