/** Tests for the release tag check. */
import { expect, test } from "vitest";
import { pubkeyMissing, versionMismatch } from "./check-version";

test("a tag matching the app version passes", () => {
  expect(versionMismatch("v0.2.0", "0.2.0")).toBeNull();
});

test("a tag ahead of the app version names both", () => {
  const msg = versionMismatch("v0.2.0", "0.1.0");
  expect(msg).toContain("0.2.0");
  expect(msg).toContain("0.1.0");
});

test("a tag without the v prefix is refused", () => {
  expect(versionMismatch("0.2.0", "0.2.0")).not.toBeNull();
});

test("a release can't ship without the updater public key", () => {
  expect(pubkeyMissing("")).toContain("pubkey");
  expect(pubkeyMissing(undefined)).toContain("pubkey");
  expect(pubkeyMissing("dW50cnVzdGVkIGNvbW1lbnQ6")).toBeNull();
});
