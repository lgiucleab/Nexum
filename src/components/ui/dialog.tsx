/**
 * Dialog primitive on HeroUI v3's Modal (React Aria underneath: focus trapping, Escape,
 * screen-reader roles, nested dialogs). Keeps the app's shadcn-style API: `Dialog` with
 * `open` / `onOpenChange`, then `DialogContent`, `DialogTitle`, `DialogDescription` and
 * `DialogClose` inside it.
 */
import { Drawer, Modal } from "@heroui/react";
import { createContext, use, type ComponentProps, type ReactNode } from "react";
import { cn } from "../../lib/cn";

/** Open state shared from `Dialog` to its parts. */
const DialogState = createContext<{ open: boolean; onOpenChange: (open: boolean) => void }>({
  open: false,
  onOpenChange: () => {},
});

/** The dialog root; control it with `open` / `onOpenChange`. */
export function Dialog({
  open = false,
  onOpenChange = () => {},
  children,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return <DialogState value={{ open, onOpenChange }}>{children}</DialogState>;
}

/** Props of the centred panel. */
type ContentProps = {
  className?: string;
  children: ReactNode;
  /** Keeps Escape from closing it (a running install in a terminal, for example). */
  isKeyboardDismissDisabled?: boolean;
  /** Accepted for callers written for Radix; React Aria wires the description itself. */
  "aria-describedby"?: string;
};

/** The centred panel with a dimmed backdrop and a close button. */
export function DialogContent({ className, children, isKeyboardDismissDisabled }: ContentProps) {
  const { open, onOpenChange } = use(DialogState);
  return (
    <Modal.Backdrop
      isOpen={open}
      onOpenChange={onOpenChange}
      isDismissable
      isKeyboardDismissDisabled={isKeyboardDismissDisabled}
    >
      <Modal.Container>
        <Modal.Dialog
          className={cn(
            "w-[420px] max-w-[90vw] rounded-2xl p-5 text-overlay-foreground",
            className,
          )}
        >
          {children}
          <Modal.CloseTrigger className="absolute top-3 right-3" />
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

/** A side sheet sliding in from the left edge, full height, closed by Escape or the backdrop. */
export function DialogSheetContent({ className, children }: ContentProps) {
  const { open, onOpenChange } = use(DialogState);
  return (
    <Drawer.Backdrop isOpen={open} onOpenChange={onOpenChange} isDismissable>
      <Drawer.Content placement="left">
        <Drawer.Dialog
          className={cn("flex h-full w-[84%] max-w-[320px] bg-surface p-0", className)}
        >
          {children}
        </Drawer.Dialog>
      </Drawer.Content>
    </Drawer.Backdrop>
  );
}

/** The dialog's heading (required by screen readers). */
export function DialogTitle({ className, ...props }: ComponentProps<typeof Modal.Heading>) {
  return <Modal.Heading className={cn("mb-3 text-[15px] font-semibold", className)} {...props} />;
}

/** Secondary text under the title. */
export function DialogDescription({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("mb-4 text-[13px] text-muted", className)} {...props} />;
}

/** A button that closes the dialog. */
export function DialogClose({ onClick, ...props }: ComponentProps<"button">) {
  const { onOpenChange } = use(DialogState);
  return (
    <button
      type="button"
      onClick={(e) => {
        onClick?.(e);
        onOpenChange(false);
      }}
      {...props}
    />
  );
}
