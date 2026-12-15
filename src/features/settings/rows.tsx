/**
 * Settings building blocks in the layout of Claude's settings: a row with its
 * title and description on the left and its control on the right, rows split
 * by thin lines (`ROWS`), and a segmented control for small choices.
 */
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

/** Class for a list of rows: no frame, a line between rows. */
export const ROWS = "flex flex-col divide-y divide-border";

/** One setting: title and optional description, then its control. */
export function SettingRow(p: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-6 gap-y-2 py-3.5", p.className)}>
      <div className="min-w-0 flex-1">
        <div className="text-[14px] text-foreground">{p.title}</div>
        {p.description && (
          <div className="mt-0.5 text-[13.5px] text-muted-foreground">{p.description}</div>
        )}
      </div>
      {p.children && <div className="flex flex-none items-center gap-2">{p.children}</div>}
    </div>
  );
}

/** A segmented control: one option on at a time (a radio group). */
export function Segmented<T extends string>(p: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={p.label} className="flex rounded-lg bg-[#2e2e2e] p-0.5">
      {p.options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === p.value}
          onClick={() => p.onChange(o.value)}
          className={cn(
            "rounded-md px-3 py-1 text-[14px]",
            o.value === p.value
              ? "bg-secondary text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
