import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { EffortSlider } from "./effort-slider";

const claude = ["low", "medium", "high", "xhigh", "max", "ultracode"].map((id) => ({
  id,
  label: id,
}));

afterEach(() => act(() => void i18n.changeLanguage("en")));

describe("EffortSlider", () => {
  it("arrow right commits the next level", () => {
    const onValueChange = vi.fn();
    render(<EffortSlider levels={claude} defaultValue="medium" onValueChange={onValueChange} />);
    const slider = screen.getByRole("slider");
    slider.focus();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onValueChange).toHaveBeenCalledWith("high");
  });

  it("two levels give two stops", () => {
    render(
      <EffortSlider
        levels={[
          { id: "standard", label: "Standard" },
          { id: "ultracode", label: "Ultracode" },
        ]}
      />,
    );
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuemax", "1");
  });

  it("shows spanish labels", async () => {
    await act(() => i18n.changeLanguage("es"));
    render(<EffortSlider levels={claude} recommended="medium" />);
    expect(screen.getByText("Esfuerzo")).toBeInTheDocument();
    expect(screen.getByText("Recomendado")).toBeInTheDocument();
  });

  // jsdom folds calc(8px + (100% - 16px) * 0.2) into 20% + 4.8px: stop 1 of 5.
  it("recommended sits under medium", () => {
    render(<EffortSlider levels={claude} recommended="medium" />);
    expect(screen.getByText("Recommended").style.left).toContain("20% + 4.8px");
  });
});
