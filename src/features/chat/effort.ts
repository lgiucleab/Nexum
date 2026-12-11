/**
 * Effort stops per CLI: which levels the effort slider offers for each client, how a
 * slider stop maps to the CLI's own effort value, and how a stored value maps back.
 * "ultracode" is always the last stop; it means "highest effort plus agent team".
 */
import type { ClientKind } from "@/lib/api";

/** The stops of the slider and the one marked as recommended. `ids` always ends with "ultracode". */
export type EffortStops = { ids: string[]; recommended: string };

/** Effort levels a Codex model supports, read from `codex debug models`. */
export type CodexLevels = { supported: string[]; default: string };

/** Slider stops for a client. Codex uses its own supported levels when known. */
export function effortStops(client: ClientKind, codex?: CodexLevels): EffortStops {
  switch (client) {
    case "claude":
      return { ids: ["low", "medium", "high", "xhigh", "max", "ultracode"], recommended: "medium" };
    case "codex":
      // Codex's own "ultra" is folded into the shared "ultracode" stop.
      return codex
        ? {
            ids: [...codex.supported.filter((id) => id !== "ultra"), "ultracode"],
            recommended: codex.default,
          }
        : { ids: ["low", "medium", "high", "xhigh", "ultracode"], recommended: "medium" };
    default:
      return { ids: ["standard", "ultracode"], recommended: "standard" };
  }
}

/** The effort value to hand to the CLI for a stop, or null when the CLI takes none. */
export function effortToCli(client: ClientKind, id: string, codex?: CodexLevels): string | null {
  if (client === "claude") return id === "ultracode" ? "max" : id;
  if (client === "codex") {
    if (id !== "ultracode") return id;
    const supported = codex?.supported ?? [];
    // Prefer Codex's own "ultra"; otherwise the highest level it has.
    return supported.includes("ultra") ? "ultra" : (supported[supported.length - 1] ?? "xhigh");
  }
  return null;
}

/** The stop to show for a stored effort: team auto means ultracode, unknown values fall back to the recommended stop. */
export function levelFromStored(
  client: ClientKind,
  effort: string | null,
  teamAuto: boolean,
): string {
  if (teamAuto) return "ultracode";
  const stops = effortStops(client);
  return effort && stops.ids.includes(effort) ? effort : stops.recommended;
}

/** The stop just before "ultracode". */
export function stopBefore(stops: EffortStops): string {
  return stops.ids[stops.ids.indexOf("ultracode") - 1];
}
