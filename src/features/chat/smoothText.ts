/**
 * Even-paced streaming. The CLI sends a reply in uneven chunks; a reply that
 * is first seen while it streams is revealed a few words per frame instead,
 * faster when it falls behind, and each new word fades in (`rehypeWords`).
 * History and reduced-motion users get the whole text at once.
 */
import { useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "../../lib/lumesec/motion";

/** How much of `text` to show next frame, from `n` shown now: ends on a word break. */
export function nextShown(text: string, n: number): number {
  if (n >= text.length) return text.length;
  // At least 3 characters a frame (~180/s), and a tenth of the backlog when behind.
  const next = n + Math.max(3, Math.ceil((text.length - n) / 10));
  const gap = text.slice(next).search(/\s/);
  return gap === -1 ? text.length : next + gap;
}

/** `text` as far as it has been revealed; `live` = the reply is streaming now. */
export function useSmoothText(text: string, live: boolean): { shown: string; paced: boolean } {
  // Decided once: only a reply that started streaming in view is paced.
  const [paced] = useState(() => live && !prefersReducedMotion());
  const [count, setCount] = useState(paced ? 0 : Infinity);
  // Where the reveal is, kept across text updates (each restarts the frame loop).
  const at = useRef(0);
  useEffect(() => {
    if (!paced) return;
    let frame = 0;
    const tick = () => {
      if (at.current >= text.length) return;
      at.current = nextShown(text, at.current);
      setCount(at.current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [paced, text]);
  return { shown: paced ? text.slice(0, count) : text, paced };
}

/** A HAST node, as much of it as `rehypeWords` needs. */
type Node = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
};

/** Wraps every word outside code in a span that fades in when it first appears. */
function wrap(node: Node): void {
  if (!node.children || node.tagName === "pre" || node.tagName === "code") return;
  node.children = node.children.flatMap((child): Node[] => {
    if (child.type !== "text") {
      wrap(child);
      return [child];
    }
    return (child.value ?? "")
      .split(/(\s+)/)
      .filter(Boolean)
      .map((part) =>
        /^\s+$/.test(part)
          ? { type: "text", value: part }
          : {
              type: "element",
              tagName: "span",
              properties: { className: ["word-in"] },
              children: [{ type: "text", value: part }],
            },
      );
  });
}

/** Rehype plugin: React keeps the spans already shown, so only new words animate. */
export const rehypeWords = () => (tree: Node) => wrap(tree);
