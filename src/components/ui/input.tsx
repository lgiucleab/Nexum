/**
 * Text input primitive with HeroUI v3's field styles (background, border, focus and invalid
 * states come from the field tokens). `aria-invalid` shows the error state.
 */
import * as React from "react";
import { inputVariants } from "@heroui/styles";
import { cn } from "@/lib/utils";

/** A full-width, compact text input. */
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      data-invalid={props["aria-invalid"] ? "true" : undefined}
      className={cn(inputVariants({ fullWidth: true }), "h-8 py-1 text-[14px]", className)}
      {...props}
    />
  );
}

export { Input };
