/** Shared class names for the sync screens' buttons, inputs and boxes. */
export const btn =
  "rounded-[8px] border border-line2 bg-panel2 px-3.5 py-1.5 font-medium disabled:opacity-50";
export const btnPrimary =
  "rounded-[8px] border border-amber bg-amber px-3.5 py-1.5 font-semibold text-on-amber disabled:opacity-50";
export const btnGhost =
  "rounded-[8px] px-3.5 py-1.5 font-medium text-dim hover:text-text disabled:opacity-50";
export const btnDanger =
  "rounded-[8px] border border-red/35 px-3.5 py-1.5 font-medium text-red disabled:opacity-50";
export const input =
  "rounded-[8px] border border-line2 bg-bg px-2.5 py-1.5 font-mono text-text outline-none focus:border-amber";
export const card = "rounded-[10px] border border-line bg-bg px-3.5 py-3";
export const heading = "text-[15px] font-semibold";
export const footer =
  "-mx-5 -mb-5 mt-4 flex justify-end gap-2 border-t border-line bg-panel2 px-5 py-3.5";

/** An 8-digit pairing code as `1234 · 5678`. */
export const formatCode = (code: string) => `${code.slice(0, 4)} · ${code.slice(4)}`;
