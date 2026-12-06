/** Tests for base64 decoding of PTY output. */
import { expect, test } from "vitest";
import { base64ToBytes } from "./base64";

test("decodes ASCII and multi-byte UTF-8 bytes", () => {
  // "hi ñ" in UTF-8 is 68 69 20 c3 b1.
  expect(Array.from(base64ToBytes("aGkgw7E="))).toEqual([0x68, 0x69, 0x20, 0xc3, 0xb1]);
});

test("decodes an empty string to no bytes", () => {
  expect(base64ToBytes("").length).toBe(0);
});
