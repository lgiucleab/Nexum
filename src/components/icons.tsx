/**
 * Nexum's own icons: small inline SVGs drawn with `currentColor`, so they take
 * the text color around them. CLI logos are not here (see ClientBadge).
 */
import type { SVGProps } from "react";

/** Shared SVG frame: 16×16 grid, 1.5px strokes. */
function Icon({ children, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

/** A cross, for closing. */
export const XIcon = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
);
