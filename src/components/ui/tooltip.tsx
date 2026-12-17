/**
 * Tooltip primitive on HeroUI v3's Tooltip (React Aria underneath). `Tip` is the one-line
 * form used across the app.
 */
import { Tooltip } from "@heroui/react";
import { Focusable } from "react-aria-components";
import { Fragment, type ComponentProps, type ReactNode } from "react";

/** Kept for callers that wrapped the app for Radix; React Aria needs no provider. */
export const TooltipProvider = Fragment as (props: {
  children: ReactNode;
  delayDuration?: number;
}) => ReactNode;

/** Shows `label` when `children` (a single focusable element) is hovered or focused. */
export function Tip({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <Tooltip delay={300} closeDelay={0}>
      <Focusable>{children as ComponentProps<typeof Focusable>["children"]}</Focusable>
      <Tooltip.Content offset={6} className="text-[12.5px]">
        {label}
      </Tooltip.Content>
    </Tooltip>
  );
}
