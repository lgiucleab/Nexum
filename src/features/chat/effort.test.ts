import { describe, expect, it } from "vitest";
import { effortStops, levelFromStored } from "./effort";

describe("effort stops", () => {
  it("claude ends on its own max", () => {
    expect(effortStops("claude")?.ids).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });
  it("codex ends on its own highest level", () => {
    expect(effortStops("codex")).toEqual({
      ids: ["low", "medium", "high", "xhigh"],
      recommended: "medium",
    });
  });
  it("opencode and gemini take no effort, so no slider", () => {
    expect(effortStops("open_code")).toBeNull();
    expect(effortStops("gemini")).toBeNull();
  });
  it("a stored level shows; none or an unknown one shows the recommended stop", () => {
    const stops = effortStops("claude")!;
    expect(levelFromStored(stops, "max")).toBe("max");
    expect(levelFromStored(stops, null)).toBe("medium");
    expect(levelFromStored(stops, "ultracode")).toBe("medium");
  });
});
