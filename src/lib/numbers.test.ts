/** Tests for money and percent formatting in the interface language. */
import { expect, test } from "vitest";
import { money, percent } from "./numbers";

test("money follows the language's number format", () => {
  expect(money(2, "USD", "en")).toBe("$2.00");
  expect(money(1.84, "EUR", "en")).toBe("€1.84");
  // Spanish puts the comma and the symbol after, with a no-break space.
  expect(money(1.84, "EUR", "es")).toMatch(/^1,84\s€$/);
  // A cost that rounds to zero (or is -0) never shows a minus sign.
  expect(money(-0, "USD", "en")).toBe("$0.00");
  expect(money(-0.001, "USD", "en")).toBe("$0.00");
});

test("percent follows the language too", () => {
  expect(percent(62, "en")).toBe("62%");
  expect(percent(100, "es")).toMatch(/^100\s%$/);
});
