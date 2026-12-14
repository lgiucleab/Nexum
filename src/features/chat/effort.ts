/**
 * Effort stops per CLI: which levels the effort slider offers for each client, and how a
 * stored value maps back to a stop. The last stop is the CLI's own highest level.
 */
import type { ClientKind } from "@/lib/api";

/** The stops of the slider and the one marked as recommended. */
export type EffortStops = { ids: string[]; recommended: string };

/** Slider stops for a client; null for a CLI that takes no effort (OpenCode). */
export function effortStops(client: ClientKind): EffortStops | null {
  switch (client) {
    case "claude":
      return { ids: ["low", "medium", "high", "xhigh", "max"], recommended: "medium" };
    case "codex":
      return { ids: ["low", "medium", "high", "xhigh"], recommended: "medium" };
    default:
      return null;
  }
}

/** The stop to show for a stored effort; unknown values fall back to the recommended stop. */
export function levelFromStored(stops: EffortStops, effort: string | null): string {
  return effort && stops.ids.includes(effort) ? effort : stops.recommended;
}
