/** A small pill in the composer that opens a menu of choices (model, effort, permissions, account). */
import type { ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { cn } from "../../lib/cn";

/** One choice: its value (null = the CLI's default) and its label. */
export type Choice<V> = { value: V; label: ReactNode };

/** Props: the pill's text, the menu heading, the choices, and what picking one calls. */
type Props<V> = {
  label: ReactNode;
  heading: ReactNode;
  choices: Choice<V>[];
  onPick: (value: V) => void;
  attention?: boolean;
};

/** The pill and its menu. */
export function OptionPill<V>({ label, heading, choices, onPick, attention }: Props<V>) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "rounded-md bg-muted px-2 py-0.5 text-[11.5px] whitespace-nowrap text-muted-foreground hover:text-foreground",
            attention && "bg-primary-soft text-primary",
          )}
        >
          {label}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start">
        <DropdownMenuLabel>{heading}</DropdownMenuLabel>
        {choices.map((c, i) => (
          <DropdownMenuItem key={i} onSelect={() => onPick(c.value)}>
            {c.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
