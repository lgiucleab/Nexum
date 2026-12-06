/** Tests for installing from a URL or package name typed by the user. */
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import "../../i18n";
import { InstallFromSource } from "./InstallFromSource";

test("install from source refuses a leading dash", () => {
  const onInstall = vi.fn();
  render(<InstallFromSource client="gemini" onInstall={onInstall} />);
  const field = screen.getByRole("textbox", { name: "Install from URL" });
  fireEvent.change(field, { target: { value: "--help" } });
  fireEvent.click(screen.getByRole("button", { name: "Install" }));
  expect(onInstall).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toBeInTheDocument();
  fireEvent.change(field, { target: { value: "https://github.com/example/ext" } });
  fireEvent.click(screen.getByRole("button", { name: "Install" }));
  expect(onInstall).toHaveBeenCalledWith("https://github.com/example/ext");
});
