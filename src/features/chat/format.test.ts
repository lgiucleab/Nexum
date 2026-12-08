/** Tests for the chat's time formatting. */
import { expect, test } from "vitest";
import { clock, sendTime } from "./format";

const evening = new Date(2026, 11, 8, 19, 50).getTime();

test("clock has no leading zero on the hour in 12-hour locales", () => {
  expect(clock(evening, "en-US")).toMatch(/^7:50/);
  expect(clock(evening, "es-ES")).toBe("19:50");
});

test("a send time further than a day out names the weekday", () => {
  const now = evening - 3 * 86_400_000;
  expect(sendTime(evening, "en-US", now)).toMatch(/^Tue,? 7:50/);
  expect(sendTime(evening - 3_600_000, "en-US", evening - 7_200_000)).toMatch(/^6:50/);
});
