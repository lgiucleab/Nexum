/**
 * Test helper: pretends the window is `px` wide by answering `max-width`
 * media queries (every other query, such as the color scheme, is false).
 */
import { vi } from "vitest";

/** Replaces `window.matchMedia` for the current test; vitest's `restoreAllMocks` or a new call undoes it. */
export function setWidth(px: number) {
  window.matchMedia = vi.fn((query: string) => {
    const max = /max-width:\s*([\d.]+)px/.exec(query);
    return {
      matches: !!max && px <= Number(max[1]),
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      onchange: null,
      dispatchEvent: () => false,
    };
  }) as unknown as typeof window.matchMedia;
}
