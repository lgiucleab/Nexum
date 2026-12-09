/** Tests for finding the dev server address in terminal output. */
import { expect, test } from "vitest";
import { localUrl } from "./urls";

test("finds the first localhost address, ignoring colors", () => {
  expect(
    localUrl(
      "  \x1b[32m➜\x1b[39m  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\n",
    ),
  ).toBe("http://localhost:5173/");
  expect(localUrl("ready on http://127.0.0.1:3000, network http://192.168.1.4:3000")).toBe(
    "http://127.0.0.1:3000",
  );
  expect(localUrl("Listening on https://example.com")).toBeNull();
  // A dev server always prints a port; https can't be framed (the CSP allows http only).
  expect(localUrl("curl http://localhost/api")).toBeNull();
  expect(localUrl("https://localhost:8443")).toBeNull();
});
