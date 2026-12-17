/**
 * Button primitive: a native <button> wearing HeroUI v3's button styles, so Radix triggers
 * (`asChild`) keep working while the look follows DESIGN.md. Variants map to HeroUI's.
 */
import * as React from "react";
import { buttonVariants as heroButton } from "@heroui/styles";
import { cn } from "@/lib/utils";
import { Slot } from "radix-ui";

/** The app's variant names, mapped to HeroUI's. */
const VARIANT = {
  default: "primary",
  destructive: "danger",
  outline: "outline",
  secondary: "secondary",
  ghost: "ghost",
  link: "ghost",
} as const;

/** Sizes: HeroUI's sm/md/lg, plus the app's compact extra-small and square icon sizes. */
const SIZE = {
  default: { size: "sm", extra: "" },
  xs: { size: "sm", extra: "h-6 gap-1 px-2 text-xs md:h-6 [&_svg]:size-3" },
  sm: { size: "sm", extra: "h-7 px-3 text-[13px] md:h-7" },
  lg: { size: "lg", extra: "" },
  icon: { size: "sm", extra: "", iconOnly: true },
  "icon-xs": { size: "sm", extra: "size-6 md:size-6 [&_svg]:size-3", iconOnly: true },
  "icon-sm": { size: "sm", extra: "", iconOnly: true },
  "icon-lg": { size: "lg", extra: "", iconOnly: true },
} as const;

type Variant = keyof typeof VARIANT;
type Size = keyof typeof SIZE;

/** The class list for a variant and size (also used to style links as buttons). */
function buttonVariants({
  variant = "default",
  size = "default",
  className,
}: { variant?: Variant | null; size?: Size | null; className?: string } = {}) {
  const s = SIZE[size ?? "default"];
  return cn(
    heroButton({
      variant: VARIANT[variant ?? "default"],
      size: s.size,
      isIconOnly: "iconOnly" in s,
    }),
    s.extra,
    variant === "link" && "underline-offset-4 hover:underline",
    className,
  );
}

/** A button; `asChild` renders the child element instead (for Radix triggers and links). */
function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> & {
  variant?: Variant | null;
  size?: Size | null;
  asChild?: boolean;
}) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={buttonVariants({ variant, size, className })}
      {...props}
    />
  );
}

export { Button, buttonVariants };
