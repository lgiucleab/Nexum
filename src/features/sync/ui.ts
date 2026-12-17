/** Shared class names for the sync screens' boxes, headings and footers (buttons and inputs are the shadcn ones). */
export const card = "rounded-[10px] border border-border bg-background px-3.5 py-3";
export const heading = "text-[16px] font-semibold";
export const footer =
  "-mx-5 -mb-5 mt-4 flex justify-end gap-2 border-t border-border bg-default px-5 py-3.5";

/** An 8-digit pairing code as `1234 · 5678`. */
export const formatCode = (code: string) => `${code.slice(0, 4)} · ${code.slice(4)}`;
