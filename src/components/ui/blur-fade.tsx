/**
 * BlurFade: content fades in from a small blur and offset as it appears.
 * The look follows Magic UI's BlurFade (https://magicui.design/docs/components/blur-fade,
 * MIT licence); done with one CSS keyframe (`blur-fade` in index.css) instead of
 * an animation library. Under `prefers-reduced-motion` index.css stops it.
 */
import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** BlurFade's options. */
interface BlurFadeProps {
  children: ReactNode;
  className?: string;
  /** Seconds. */
  duration?: number;
}

/** Wraps `children` in a div that blurs and fades them in when it mounts. */
export function BlurFade({ children, className, duration = 0.4 }: BlurFadeProps) {
  return (
    <div
      className={cn("animate-blur-fade", className)}
      style={{ "--blur-fade-duration": `${duration}s` } as CSSProperties}
    >
      {children}
    </div>
  );
}
