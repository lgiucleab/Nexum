import { describe, expect, it } from "vitest";
import { effortStops, effortToCli, levelFromStored, stopBefore } from "./effort";

describe("effort stops", () => {
  it("claude ultracode sends max", () => {
    expect(effortToCli("claude", "ultracode")).toBe("max");
    expect(effortToCli("claude", "xhigh")).toBe("xhigh");
  });
  it("claude null shows medium", () => {
    expect(levelFromStored("claude", null, false)).toBe("medium");
  });
  it("team auto shows ultracode", () => {
    expect(levelFromStored("claude", "low", true)).toBe("ultracode");
  });
  it("opencode has standard then ultracode and sends nothing", () => {
    expect(effortStops("open_code").ids).toEqual(["standard", "ultracode"]);
    expect(effortToCli("open_code", "ultracode")).toBeNull();
  });
  it("gemini has standard then ultracode", () => {
    expect(effortStops("gemini")).toEqual({
      ids: ["standard", "ultracode"],
      recommended: "standard",
    });
    expect(effortToCli("gemini", "standard")).toBeNull();
  });
  it("codex folds ultra into ultracode", () => {
    const c = { supported: ["low", "medium", "high", "xhigh", "max", "ultra"], default: "low" };
    const stops = effortStops("codex", c);
    expect(stops.ids).toEqual(["low", "medium", "high", "xhigh", "max", "ultracode"]);
    expect(stops.recommended).toBe("low");
    expect(effortToCli("codex", "ultracode", c)).toBe("ultra");
  });
  it("codex without ultra sends its highest", () => {
    const c = { supported: ["low", "medium", "high", "xhigh"], default: "medium" };
    expect(effortToCli("codex", "ultracode", c)).toBe("xhigh");
  });
  it("codex without data uses the default list", () => {
    expect(effortStops("codex")).toEqual({
      ids: ["low", "medium", "high", "xhigh", "ultracode"],
      recommended: "medium",
    });
  });
  it("stop before ultracode", () => {
    expect(stopBefore(effortStops("claude"))).toBe("max");
  });
});
