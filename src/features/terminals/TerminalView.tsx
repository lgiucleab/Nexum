/**
 * A pane body that shows one of the registry's terminals. Unmounting only
 * hides the terminal; its program keeps running until the registry kills it.
 */
import { useEffect, useRef } from "react";
import { terminals } from "./registry";

/** Shows the registry's terminal `termKey`. */
export function TerminalView({ termKey }: { termKey: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    terminals.attach(termKey, box.current!);
    return () => terminals.detach(termKey);
  }, [termKey]);
  return <div ref={box} className="h-full w-full overflow-hidden bg-background" />;
}
