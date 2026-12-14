import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { EffortSlider } from "./effort-slider";

const claude = ["low", "medium", "high", "xhigh", "max"].map((id) => ({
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
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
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

  // jsdom folds calc(8px + (100% - 16px) * 0.25) into 25% + 4px: stop 1 of 4.
  it("recommended sits under medium", () => {
    render(<EffortSlider levels={claude} recommended="medium" />);
    expect(screen.getByText("Recommended").style.left).toContain("25% + 4px");
  });

  it("omitted default starts at the recommended stop", () => {
    render(<EffortSlider levels={claude} recommended="medium" />);
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "1");
  });

  it("an unknown value shows the recommended stop, else the first", () => {
    render(<EffortSlider levels={claude} value="bogus" recommended="medium" />);
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "1");
    render(<EffortSlider levels={claude} value="bogus" />);
    expect(screen.getAllByRole("slider")[1]).toHaveAttribute("aria-valuenow", "0");
  });
});
