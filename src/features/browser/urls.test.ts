/** Tests for the Browser panel's address rules: what it frames and what it finds in terminal output. */
import { expect, test } from "vitest";
import { addAddress, frameable, localUrls } from "./urls";

const APP = "http://localhost:1420";

test("frames only http on localhost, 127.0.0.1 or [::1] with a port", () => {
  expect(frameable("http://localhost:5173/pricing", APP)).toBe("http://localhost:5173/pricing");
  expect(frameable("http://127.0.0.1:3000", APP)).toBe("http://127.0.0.1:3000/");
  expect(frameable("http://[::1]:8080/", APP)).toBe("http://[::1]:8080/");
  // Typed without a scheme, as dev servers' addresses often are.
  expect(frameable("localhost:5173", APP)).toBe("http://localhost:5173/");
});

test("refuses other schemes, hosts, a missing port and the app's own origin", () => {
  for (const bad of [
    "https://localhost:5173",
    "https://example.com",
    "http://example.com:80/",
    "http://localhost.evil.com:5173",
    "http://localhost",
    "http://localhost/api",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "data:text/html,hi",
    "",
    APP,
    `${APP}/settings`,
  ])
    expect(frameable(bad, APP), bad).toBeNull();
  // On Windows the app is served from http://tauri.localhost; another origin is not refused for it.
  expect(frameable("http://localhost:1420", "http://tauri.localhost")).toBe(
    "http://localhost:1420/",
  );
});

test("finds every local address in recorded terminal output, ignoring colours", () => {
  const vite =
    "\n  \x1b[32m\x1b[1mVITE\x1b[22m v6.0.1\x1b[39m  ready in 312 ms\n\n" +
    "  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\n" +
    "  \x1b[32m➜\x1b[39m  \x1b[1mNetwork\x1b[22m: \x1b[36mhttp://192.168.1.4:5173/\x1b[39m\n";
  expect(localUrls(vite)).toEqual(["http://localhost:5173/"]);
  expect(localUrls("api on http://127.0.0.1:3000, storybook http://[::1]:6006/")).toEqual([
    "http://127.0.0.1:3000",
    "http://[::1]:6006/",
  ]);
  expect(localUrls("Listening on https://localhost:8443 and curl http://localhost/api")).toEqual(
    [],
  );
});

test("keeps distinct addresses newest first, a repeat moves to the front, at most five", () => {
  let list = addAddress([], { url: "http://localhost:5173/", source: "bun run dev" });
  list = addAddress(list, { url: "http://localhost:6006/", source: null });
  expect(list.map((a) => a.url)).toEqual(["http://localhost:6006/", "http://localhost:5173/"]);
  list = addAddress(list, { url: "http://localhost:5173/", source: "bun run dev" });
  expect(list.map((a) => a.url)).toEqual(["http://localhost:5173/", "http://localhost:6006/"]);
  for (const port of [1, 2, 3, 4, 5])
    list = addAddress(list, { url: `http://localhost:${port}/`, source: null });
  expect(list).toHaveLength(5);
  expect(list[0].url).toBe("http://localhost:5/");
});
