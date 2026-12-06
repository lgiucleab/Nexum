/**
 * The square letter badge that marks which CLI a session or account uses,
 * filled with the account's color (DESIGN §6: account color marks the badge).
 */
import type { ClientKind } from "../lib/api";
import { cn } from "../lib/cn";

/** One letter per CLI. Letters, not words, so they need no translation. */
const LETTER: Record<ClientKind, string> = { claude: "C", codex: "X", gemini: "G", open_code: "O" };

/** A `size`-pixel badge with the CLI's letter in `color`. */
export function ClientBadge({
  client,
  color,
  size = 22,
}: {
  client: ClientKind;
  color: string;
  size?: number;
}) {
  return (
    <span
      className={cn("grid flex-none place-items-center rounded-md font-bold text-[#111]")}
      style={{ background: color, width: size, height: size, fontSize: Math.round(size / 2) }}
      aria-hidden="true"
    >
      {LETTER[client]}
    </span>
  );
}
