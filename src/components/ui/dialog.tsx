/**
 * Dialog primitive in Nexum's colors, following shadcn/ui's dialog (Radix
 * underneath, for focus trapping, Escape and screen-reader roles).
 */
import { Dialog as D } from "radix-ui";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/cn";
import { XIcon } from "../icons";
import { BlurFade } from "./blur-fade";

/** The dialog root; control it with `open` / `onOpenChange`. */
export const Dialog = D.Root;
/** The element that opens the dialog. */
export const DialogTrigger = D.Trigger;

/** The centered panel with a dimmed backdrop and a close button; its body blurs in as it opens. */
export function DialogContent({ className, children, ...props }: ComponentProps<typeof D.Content>) {
  const { t } = useTranslation();
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-40 bg-black/60 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <D.Content
        className={cn(
          "fixed top-1/2 left-1/2 z-50 w-[420px] max-w-[90vw] -translate-x-1/2 -translate-y-1/2",
          "rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-[0_16px_60px_rgba(0,0,0,0.45)] outline-none",
          className,
        )}
        {...props}
      >
        <BlurFade duration={0.25}>{children}</BlurFade>
        <D.Close
          className="absolute top-3 right-3 grid h-7 w-7 place-items-center rounded-md text-faint hover:text-foreground"
          aria-label={t("common.close")}
        >
          <XIcon />
        </D.Close>
      </D.Content>
    </D.Portal>
  );
}

/** A side sheet sliding in from the left edge, full height, closed by Escape or the backdrop. */
export function DialogSheetContent({
  className,
  children,
  ...props
}: ComponentProps<typeof D.Content>) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-40 bg-black/60 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <D.Content
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-[84%] max-w-[320px] border-r border-input bg-card text-card-foreground outline-none",
          "data-[state=open]:animate-in data-[state=open]:slide-in-from-left",
          className,
        )}
        {...props}
      >
        {children}
      </D.Content>
    </D.Portal>
  );
}

/** The dialog's heading (required by screen readers). */
export function DialogTitle({ className, ...props }: ComponentProps<typeof D.Title>) {
  return <D.Title className={cn("mb-3 text-[14px] font-semibold", className)} {...props} />;
}

/** Secondary text under the title. */
export function DialogDescription({ className, ...props }: ComponentProps<typeof D.Description>) {
  return (
    <D.Description className={cn("mb-4 text-[12px] text-muted-foreground", className)} {...props} />
  );
}

/** Closes the dialog when its child is clicked. */
export const DialogClose = D.Close;
