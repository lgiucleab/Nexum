/**
 * Effort slider: a stop slider from fastest to smartest. The thumb snaps on a slightly
 * under-damped spring and the level name rolls like a picker wheel.
 * Adapted from the "Ultracode slider" of LumeSec Elements (https://elements.lumesec.ai), MIT licence,
 * Copyright (c) 2026 LumeSec Technologies GmbH. Changes: the levels come in as a prop, text comes from
 * react-i18next, and the Ultracode stop and its effects are removed.
 */
import * as React from "react";
import { useTranslation } from "react-i18next";

import { clamp } from "@/lib/lumesec/math";
import {
  prefersReducedMotion,
  springStep,
  useAnimationLoop,
  useLazyRef,
  useReducedMotion,
} from "@/lib/lumesec/motion";
import { ROLL_TIMING } from "@/lib/lumesec/roll-text";
import { useControllableState } from "@/lib/lumesec/use-controllable-state";
import { cn } from "@/lib/utils";

/** Id of an effort level, from fastest to smartest. */
export type EffortLevel = string;

/** One stop on the slider: its id and its already-translated name. */
export interface EffortLevelInfo {
  readonly id: EffortLevel;
  readonly label: string;
}

export interface EffortSliderProps extends Omit<React.ComponentProps<"div">, "defaultValue"> {
  /** The committed level (controlled). Use with `onValueChange`. */
  value?: EffortLevel;
  /** The level the slider starts at when uncontrolled. */
  defaultValue?: EffortLevel;
  /** Called when the user commits a new level: on pointer release, or on each key press that changes the level. */
  onValueChange?: (value: EffortLevel) => void;
  /** Called on press and while dragging, each time the level under the pointer changes. */
  onValueInput?: (value: EffortLevel) => void;
  /** The stops, from fastest to smartest. */
  levels: readonly EffortLevelInfo[];
  /** The level that gets the taller tick and the "Recommended" caption. */
  recommended?: EffortLevel;
  /** Dims the slider and blocks pointer and keyboard changes. The track and the help button leave the tab order. */
  disabled?: boolean;
}

/**
 * Effort slider. The level name rolls in the direction of the change, and the thumb snaps on a slightly
 * under-damped spring.
 *
 * @example
 * <EffortSlider levels={levels} defaultValue="high" recommended="medium" onValueChange={(level) => save(level)} />
 */
export function EffortSlider({
  value,
  defaultValue,
  onValueChange,
  onValueInput,
  levels,
  recommended,
  disabled = false,
  className,
  ...props
}: EffortSliderProps) {
  const { t } = useTranslation();
  const last = levels.length - 1;
  const recommendedIndex = levelIndex(recommended ?? "", levels, -1);
  // An omitted or unknown level uses the recommended stop, else the first.
  const fallbackIndex = Math.max(recommendedIndex, 0);
  const [committed, setCommitted] = useControllableState<EffortLevel>({
    value,
    defaultValue: defaultValue ?? levels[fallbackIndex].id,
    onChange: onValueChange,
  });
  const committedIndex = levelIndex(committed, levels, fallbackIndex);
  const strings = {
    effort: t("effort.title"),
    faster: t("effort.faster"),
    smarter: t("effort.smarter"),
    recommended: t("effort.recommended"),
    help: t("effort.help"),
    note: t("effort.note"),
  };
  const reducedMotion = useReducedMotion();

  /** The level under the pointer while dragging, else null. */
  const [liveIndex, setLiveIndex] = React.useState<number | null>(null);
  const [noteOpen, setNoteOpen] = React.useState(false);
  const noteId = React.useId();
  const [captionHalfWidth, setCaptionHalfWidth] = React.useState(30);
  // The server markup places the thumb with `left`; the loop moves it from there with a transform.
  const [thumbOrigin] = React.useState(committedIndex / last);
  const dragging = liveIndex !== null;
  const shownIndex = liveIndex ?? committedIndex;

  const panelRef = React.useRef<HTMLDivElement>(null);
  const trackRef = React.useRef<HTMLDivElement>(null);
  const thumbRef = React.useRef<HTMLDivElement>(null);
  const captionRef = React.useRef<HTMLSpanElement>(null);

  const motionRef = useLazyRef(() => createMotion(committedIndex));

  function measureCaption() {
    const half = (captionRef.current?.offsetWidth ?? 0) / 2;
    if (half) setCaptionHalfWidth(half);
  }

  const loop = useAnimationLoop(panelRef, step);

  // A committed level that changes from outside (or is refused by a controlled parent) moves the thumb.
  React.useEffect(() => {
    const state = motionRef.current;
    if (state.dragging || state.index === committedIndex) return;
    state.index = committedIndex;
    state.target = committedIndex;
    if (prefersReducedMotion()) {
      state.position = committedIndex;
      state.velocity = 0;
    }
    loop.kick();
  }, [committedIndex, dragging, motionRef, loop]);

  React.useLayoutEffect(() => {
    measureCaption();
  }, [strings.recommended]);

  // The thumb's offset is in pixels: a resized track needs it placed again.
  React.useEffect(() => {
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => loop.kick());
    observer.observe(el);
    return () => observer.disconnect();
  }, [loop]);

  function step(_time: number, delta: number) {
    const state = motionRef.current;
    if (!state.dragging || state.grabGlide) {
      if (prefersReducedMotion()) {
        state.position = state.target;
        state.velocity = 0;
      } else {
        // under-damped spring: a small, quick overshoot on snap
        springStep(state, state.target, delta);
        state.position = clamp(state.position, -0.15, last + 0.15);
      }
    }

    const thumb = thumbRef.current;
    const width = trackRef.current?.offsetWidth ?? 0;
    if (thumb && width) {
      const offset = (clamp(state.position, 0, last) / last - thumbOrigin) * (width - THUMB_WIDTH);
      thumb.style.transform = `translate3d(${offset.toFixed(2)}px,0,0)`;
    }

    const settled =
      !state.dragging &&
      Math.abs(state.position - state.target) < 0.0005 &&
      Math.abs(state.velocity) < 0.001;
    return !settled;
  }

  function dragTo(trackElement: HTMLElement, clientX: number, first: boolean) {
    const state = motionRef.current;
    const position = positionOnTrack(trackElement, clientX, last);
    if (first && !prefersReducedMotion()) {
      // glide to the press point instead of jumping
      state.target = position;
      state.grabGlide = true;
    } else {
      state.grabGlide = false;
      state.position = position;
      state.velocity = 0;
    }
    const nearest = Math.round(position);
    if (nearest !== state.lastInput) {
      state.lastInput = nearest;
      state.index = nearest;
      setLiveIndex(nearest);
      onValueInput?.(levels[nearest].id);
    }
    loop.kick();
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || disabled) return;
    event.preventDefault();
    const trackElement = event.currentTarget;
    trackElement.focus({ preventScroll: true });
    trackElement.setPointerCapture(event.pointerId);
    const state = motionRef.current;
    state.dragging = true;
    state.lastInput = state.index;
    setLiveIndex(state.index);
    dragTo(trackElement, event.clientX, true);
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (motionRef.current.dragging) dragTo(event.currentTarget, event.clientX, false);
  }

  function handlePointerUp(event: React.PointerEvent<HTMLDivElement>) {
    const state = motionRef.current;
    if (!state.dragging) return;
    const glide = state.grabGlide;
    state.dragging = false;
    state.grabGlide = false;
    const trackElement = event.currentTarget;
    if (trackElement.hasPointerCapture(event.pointerId))
      trackElement.releasePointerCapture(event.pointerId);
    const index = clamp(Math.round(glide ? state.target : state.position), 0, last);
    state.index = index;
    state.target = index;
    setLiveIndex(null);
    setCommitted(levels[index].id);
    loop.kick();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const { key } = event;
    if (disabled || keyTarget(key, 0, last) === null) return;
    event.preventDefault();
    // from the latest committed level, so presses that arrive before a re-render still add up
    setCommitted(
      (previous) =>
        levels[
          clamp(keyTarget(key, levelIndex(previous, levels, fallbackIndex), last) ?? 0, 0, last)
        ].id,
    );
  }

  return (
    <div
      data-slot="effort-slider"
      data-disabled={disabled ? "" : undefined}
      className={cn(
        "inline-block w-[248px] max-w-full [-webkit-tap-highlight-color:transparent] data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        className,
      )}
      {...props}
    >
      <div
        ref={panelRef}
        className="grid gap-2.5 rounded-xl border border-border bg-card px-3 pt-3 pb-2.5 text-[13px] leading-[1.3] text-foreground shadow-[0_10px_30px_-10px_rgba(20,18,30,.25),0_2px_6px_-2px_rgba(20,18,30,.12)]"
      >
        <div className="flex min-h-[22px] items-center gap-1.5">
          <span className="text-muted-foreground">{strings.effort}</span>
          <LevelName
            index={shownIndex}
            text={levels[shownIndex].label}
            reducedMotion={reducedMotion}
          />
          <button
            type="button"
            aria-label={strings.help}
            aria-expanded={noteOpen}
            aria-controls={noteId}
            disabled={disabled}
            onClick={() => setNoteOpen((open) => !open)}
            className="ml-auto grid size-[22px] cursor-pointer place-items-center rounded-md border-0 bg-transparent p-0 text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-attention focus-visible:outline-solid aria-expanded:bg-foreground/8 aria-expanded:text-foreground"
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.3}
              strokeLinecap="round"
              aria-hidden="true"
              className="size-3.5"
            >
              <circle cx="8" cy="8" r="6.4" />
              <path d="M6.3 6.2a1.8 1.8 0 0 1 3.5.5c0 1.2-1.8 1.5-1.8 2.6" />
              <circle cx="8" cy="11.4" r=".5" fill="currentColor" stroke="none" />
            </svg>
          </button>
        </div>
        <p
          id={noteId}
          hidden={!noteOpen}
          className="-mt-1 mb-0 text-[12px] leading-[1.45] text-muted-foreground"
        >
          {strings.note}
        </p>
        <div aria-hidden="true" className="flex justify-between text-[12px] text-muted-foreground">
          <span>{strings.faster}</span>
          <span>{strings.smarter}</span>
        </div>
        <div
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={strings.effort}
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={shownIndex}
          aria-valuetext={levels[shownIndex].label}
          aria-disabled={disabled || undefined}
          data-dragging={dragging ? "" : undefined}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onKeyDown={handleKeyDown}
          ref={trackRef}
          className="group/track relative h-[22px] cursor-pointer touch-none rounded-lg bg-muted outline-none focus-visible:shadow-[0_0_0_2px_var(--color-card),0_0_0_4px_var(--color-attention)] data-[dragging]:cursor-grabbing"
        >
          <div className="pointer-events-none absolute inset-0">
            {levels.map((level, i) => (
              <div
                key={level.id}
                className={cn(
                  "absolute top-2 -ml-px h-1.5 w-0.5 rounded-[1px] bg-foreground/24",
                  i === recommendedIndex && "top-1.5 h-2.5 bg-foreground/48",
                )}
                style={{ left: stopOffset(i, last) }}
              />
            ))}
          </div>
          <div
            ref={thumbRef}
            className="pointer-events-none absolute top-0 z-[2] h-[22px] w-4 will-change-transform"
            style={{ left: `calc((100% - ${THUMB_WIDTH}px) * ${thumbOrigin})` }}
          >
            <div className="absolute inset-0 rounded-md bg-white shadow-[0_1px_2px_rgba(0,0,0,.28),0_0_0_.5px_rgba(0,0,0,.18)] [transition:transform_.18s_cubic-bezier(.2,.8,.2,1)] group-data-[dragging]/track:[transform:scale(.9,.94)] motion-reduce:transition-none" />
          </div>
        </div>
        <div aria-hidden="true" className="relative h-[15px]">
          {recommendedIndex >= 0 && (
            <span
              ref={captionRef}
              className="absolute top-0 -translate-x-1/2 text-[11.5px] whitespace-nowrap text-muted-foreground"
              style={{
                left: `clamp(${captionHalfWidth}px, ${stopOffset(recommendedIndex, last)}, calc(100% - ${captionHalfWidth}px))`,
              }}
            >
              {strings.recommended}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/* Level name ---------------------------------------------------------------------------------------- */

interface WordMotion {
  /** 1: toward "Smarter", the wheel scrolls up and the new name rolls in from below. -1: the other way. */
  direction: number;
  animate: boolean;
}

interface LevelWord {
  key: number;
  text: string;
  enter: WordMotion;
  /** Set once a newer name replaces this one. */
  exit: WordMotion | null;
}

const STILL: WordMotion = { direction: 1, animate: false };

/** Masks the top and bottom 6px so the rolling names fade at the edges, like a scroll wheel window. */
const LEVEL_MASK =
  "linear-gradient(to bottom, transparent 0, #000 6px, #000 calc(100% - 6px), transparent 100%)";

/**
 * Picker-wheel label: names roll on a small drum.
 */
function LevelName({
  index,
  text,
  reducedMotion,
}: {
  index: number;
  text: string;
  reducedMotion: boolean;
}) {
  const [state, setState] = React.useState<{ index: number; text: string; words: LevelWord[] }>(
    () => ({
      index,
      text,
      words: [{ key: 0, text, enter: STILL, exit: null }],
    }),
  );

  // Derive the word list during render, so the new name is in the first paint after the change.
  if (state.text !== text) {
    const current = state.words[state.words.length - 1];
    // a language change swaps the name in place; reduced motion swaps it too
    const change: WordMotion = {
      direction: index > state.index ? 1 : -1,
      animate: index !== state.index && !reducedMotion,
    };
    const next: LevelWord = {
      key: current.key + 1,
      text,
      enter: change,
      exit: null,
    };
    // keep at most two outgoing names when the level changes faster than the animation
    const words = change.animate
      ? [...state.words.slice(-2, -1), { ...current, exit: change }, next]
      : [next];
    setState({ index, text, words });
  }

  const removeWord = React.useCallback((key: number) => {
    setState((value) => ({ ...value, words: value.words.filter((word) => word.key !== key) }));
  }, []);

  return (
    <span
      aria-hidden="true"
      className="relative -my-1.5 -mr-3 inline-grid justify-items-start py-1.5 pr-3 font-semibold tracking-[.005em] [perspective:180px]"
      style={{ maskImage: LEVEL_MASK, WebkitMaskImage: LEVEL_MASK }}
    >
      {state.words.map((word) => (
        <LevelNameWord key={word.key} word={word} onExited={removeWord} />
      ))}
    </span>
  );
}

function LevelNameWord({ word, onExited }: { word: LevelWord; onExited: (key: number) => void }) {
  const node = React.useRef<HTMLSpanElement>(null);
  const { key, enter, exit } = word;

  React.useLayoutEffect(() => {
    const element = node.current;
    if (!element || !enter.animate || typeof element.animate !== "function") return;
    const animation = element.animate(rollInKeyframes(enter.direction), ROLL_TIMING);
    return () => animation.cancel();
  }, [enter]);

  React.useLayoutEffect(() => {
    if (!exit) return;
    const element = node.current;
    if (!element || typeof element.animate !== "function") {
      onExited(key);
      return;
    }
    // same timing as the incoming name so both ride the drum together
    const animation = element.animate(rollOutKeyframes(exit.direction), {
      ...ROLL_TIMING,
      fill: "forwards",
    });
    animation.onfinish = () => onExited(key);
    return () => {
      animation.onfinish = null;
      animation.cancel();
    };
  }, [exit, key, onExited]);

  return (
    <span
      ref={node}
      className="col-start-1 row-start-1 inline-block [transform-origin:50%_50%_-11px] whitespace-nowrap will-change-[transform,opacity] [backface-visibility:hidden]"
    >
      {word.text}
    </span>
  );
}

/* Constants ------------------------------------------------------------------------------------------ */

// Geometry in CSS pixels
const THUMB_WIDTH = 16;
const TRACK_PAD = THUMB_WIDTH / 2;

const rollInKeyframes = (direction: number): Keyframe[] => [
  { opacity: 0, transform: `rotateX(${-direction * 88}deg)`, filter: "blur(1.2px)", offset: 0 },
  { opacity: 1, filter: "blur(0)", offset: 0.55 },
  { opacity: 1, transform: "rotateX(0deg)", filter: "blur(0)", offset: 1 },
];

const rollOutKeyframes = (direction: number): Keyframe[] => [
  { opacity: 1, transform: "rotateX(0deg)", filter: "blur(0)", offset: 0 },
  { opacity: 0.35, offset: 0.45 },
  { opacity: 0, transform: `rotateX(${direction * 88}deg)`, filter: "blur(1.2px)", offset: 1 },
];

/* Motion state --------------------------------------------------------------------------------------- */

/** Everything the animation loop mutates. Lives in a ref, never in React state. */
interface SliderMotion {
  /** Thumb position in levels, overshooting slightly on the spring. */
  position: number;
  velocity: number;
  /** Where the spring pulls the thumb. */
  target: number;
  /** The level the slider shows: the one under the pointer while dragging, else the committed one. */
  index: number;
  dragging: boolean;
  /** A press glides the thumb to the press point; moving the pointer then drags it directly. */
  grabGlide: boolean;
  /** The level `onValueInput` last reported. */
  lastInput: number;
}

function createMotion(index: number): SliderMotion {
  return {
    position: index,
    velocity: 0,
    target: index,
    index,
    dragging: false,
    grabGlide: false,
    lastInput: index,
  };
}

function levelIndex(id: string, levels: readonly EffortLevelInfo[], fallback: number) {
  const index = levels.findIndex((level) => level.id === id);
  return index >= 0 ? index : fallback;
}

/** The level a key moves to from `index` (unclamped), or null for keys the slider ignores. */
function keyTarget(key: string, index: number, last: number) {
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return index + 1;
    case "ArrowLeft":
    case "ArrowDown":
      return index - 1;
    case "Home":
    case "PageDown":
      return 0;
    case "End":
    case "PageUp":
      return last;
    default:
      return null;
  }
}

/** CSS `left` of a stop on the track: the thumb's centre never leaves the track. */
const stopOffset = (index: number, last: number) =>
  `calc(${TRACK_PAD}px + (100% - ${TRACK_PAD * 2}px) * ${index / last})`;

function positionOnTrack(trackElement: HTMLElement, clientX: number, last: number) {
  const rect = trackElement.getBoundingClientRect();
  return clamp((clientX - rect.left - TRACK_PAD) / (rect.width - 2 * TRACK_PAD), 0, 1) * last;
}
