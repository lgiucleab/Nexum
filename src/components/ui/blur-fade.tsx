/**
 * BlurFade: content fades in from a small blur and offset as it appears.
 * Copied from Magic UI (https://magicui.design/docs/components/blur-fade),
 * MIT licence, Copyright (c) 2023 Dillion Verma. Changed for Nexum: under
 * `prefers-reduced-motion` nothing moves and the content is shown at once.
 */
import { useRef, type ReactNode } from "react";
import {
  AnimatePresence,
  motion,
  useInView,
  useReducedMotion,
  type MotionProps,
  type UseInViewOptions,
  type Variants,
} from "motion/react";

type MarginType = UseInViewOptions["margin"];

/** BlurFade's options; any other motion prop goes to the wrapping div. */
interface BlurFadeProps extends MotionProps {
  children: ReactNode;
  className?: string;
  variant?: { hidden: { y: number }; visible: { y: number } };
  duration?: number;
  delay?: number;
  offset?: number;
  direction?: "up" | "down" | "left" | "right";
  /** Wait until the content scrolls into view. */
  inView?: boolean;
  inViewMargin?: MarginType;
  blur?: string;
}

/** Wraps `children` in a div that blurs and fades them in when it mounts. */
export function BlurFade({
  children,
  className,
  variant,
  duration = 0.4,
  delay = 0,
  offset = 6,
  direction = "down",
  inView = false,
  inViewMargin = "-50px",
  blur = "6px",
  ...props
}: BlurFadeProps) {
  const ref = useRef(null);
  const inViewResult = useInView(ref, { once: true, margin: inViewMargin });
  const isInView = !inView || inViewResult;
  const reduced = useReducedMotion() ?? false;
  const axis = direction === "left" || direction === "right" ? "x" : "y";
  const defaultVariants: Variants = {
    hidden: {
      [axis]: direction === "right" || direction === "down" ? -offset : offset,
      opacity: 0,
      filter: `blur(${blur})`,
    },
    visible: { [axis]: 0, opacity: 1, filter: `blur(0px)` },
  };
  const combinedVariants = variant || defaultVariants;
  return (
    <AnimatePresence>
      <motion.div
        ref={ref}
        // Reduced motion: start in the visible state, so nothing animates.
        initial={reduced ? false : "hidden"}
        animate={isInView || reduced ? "visible" : "hidden"}
        exit="hidden"
        variants={combinedVariants}
        transition={{ delay: 0.04 + delay, duration, ease: "easeOut" }}
        className={className}
        {...props}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
