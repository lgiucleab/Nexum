/** Tests for the Notifications settings dialog. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";
import { NotificationsDialog } from "./NotificationsDialog";
import { loadPrefs } from "./notify";

beforeEach(() => localStorage.clear());

test("shows a switch per kind plus the focus rule, all on at first", () => {
  render(<NotificationsDialog onClose={() => {}} />);
  const switches = screen.getAllByRole("switch");
  expect(switches).toHaveLength(6);
  expect(switches.every((s) => s.getAttribute("aria-checked") === "true")).toBe(true);
});

test("turning a switch off saves it on this device", () => {
  render(<NotificationsDialog onClose={() => {}} />);
  const sw = screen.getByRole("switch", { name: en.notify.terminal });
  fireEvent.click(sw);
  expect(sw).toHaveAttribute("aria-checked", "false");
  expect(loadPrefs().terminal).toBe(false);
  fireEvent.click(screen.getByRole("switch", { name: en.notify.onlyUnfocused }));
  expect(loadPrefs().onlyUnfocused).toBe(false);
});
