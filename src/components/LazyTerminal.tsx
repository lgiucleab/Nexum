/**
 * The built-in terminal, loaded the first time one is shown: xterm.js is a
 * large library most starts never need, so it stays out of the startup bundle.
 */
import { lazy, Suspense, type ComponentProps } from "react";
import type { Terminal as Eager } from "./Terminal";

const Loaded = lazy(() => import("./Terminal").then((m) => ({ default: m.Terminal })));

/** Same props as `Terminal`; shows nothing for the moment it takes to load. */
export function Terminal(props: ComponentProps<typeof Eager>) {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}
