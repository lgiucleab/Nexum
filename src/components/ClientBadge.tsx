/**
 * The provider logo that marks which CLI a session or account uses. The brand
 * artwork is bundled in `src/assets/logos`; the account color lives on the ring.
 */
import claude from "../assets/logos/claude.svg";
import codex from "../assets/logos/codex.svg";
import gemini from "../assets/logos/gemini.svg";
import type { ClientKind } from "../lib/api";

/** Logo file per CLI; OpenCode is inlined below so it can follow the text color. */
const LOGO: Record<Exclude<ClientKind, "open_code">, string> = { claude, codex, gemini };

/** A `size`-pixel provider logo (decorative: the CLI name is shown next to it). */
export function ClientBadge({ client, size = 22 }: { client: ClientKind; size?: number }) {
  if (client === "open_code") {
    return (
      <svg
        viewBox="0 0 240 300"
        width={size}
        height={size}
        aria-hidden="true"
        className="flex-none text-foreground"
      >
        <path d="M180 240H60V120H180V240Z" fill="currentColor" opacity=".45" />
        <path d="M180 60H60V240H180V60ZM240 300H0V0H240V300Z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <img
      alt={""}
      aria-hidden="true"
      src={LOGO[client]}
      width={size}
      height={size}
      className="flex-none"
    />
  );
}
