/**
 * Multi-line text primitive with HeroUI v3's field styles.
 */
import * as React from "react";
import { textAreaVariants } from "@heroui/styles";
import { cn } from "@/lib/utils";

/** A full-width textarea that grows with its content. */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      data-invalid={props["aria-invalid"] ? "true" : undefined}
      className={cn(
        textAreaVariants({ fullWidth: true }),
        "field-sizing-content min-h-16",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
