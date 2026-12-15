/** Tests for the Browser panel's address rules: what it loads and what it finds in terminal output. */
import { expect, test } from "vitest";
import { addAddress, browsable, localUrls } from "./urls";

const APP = "http://localhost:1420";

test("loads any http or https address, completing a missing scheme", () => {
  expect(browsable("https://example.com/a?b=1", APP)).toBe("https://example.com/a?b=1");
  expect(browsable("http://example.com", APP)).toBe("http://example.com/");
  expect(browsable("example.com", APP)).toBe("https://example.com/");
  expect(browsable("example.com:8443/x", APP)).toBe("https://example.com:8443/x");
  expect(browsable("localhost:5173", APP)).toBe("http://localhost:5173/");
  expect(browsable("127.0.0.1:3000/a", APP)).toBe("http://127.0.0.1:3000/a");
  expect(browsable("[::1]:6006", APP)).toBe("http://[::1]:6006/");
  expect(browsable("http://localhost:5173/pricing", APP)).toBe("http://localhost:5173/pricing");
});

test("refuses other schemes, Tauri's own hosts and the app's own origin", () => {
  for (const bad of [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "data:text/html,hi",
    "tauri://localhost/",
    "mailto:a@b.c",
    "http://tauri.localhost/",
    "http://ipc.localhost/cmd",
    "",
    "   ",
    APP,
    `${APP}/settings`,
  ])
    expect(browsable(bad, APP), bad).toBeNull();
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

test("words that are not an address search Google", () => {
  expect(browsable("google", APP)).toBe("https://www.google.com/search?q=google");
  expect(browsable("rust async book", APP)).toBe("https://www.google.com/search?q=rust+async+book");
  expect(browsable("what is 2+2?", APP)).toBe("https://www.google.com/search?q=what+is+2%2B2%3F");
  expect(browsable("localhost", APP)).toBe("https://www.google.com/search?q=localhost");
  expect(browsable("example.com", APP)).toBe("https://example.com/");
  expect(browsable("localhost:5173", APP)).toBe("http://localhost:5173/");
});
