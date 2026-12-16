/**
 * Vitest config: tests run inside the Workers runtime (Miniflare) with the
 * bindings from wrangler.toml plus test-only secrets, and the D1 migrations
 * available to apply in `test/setup.ts`. The desktop app's sign-in scope is
 * read from its source so the tests ask for exactly what the app asks for.
 */
import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

/** The `scope` the desktop app sends to the authorize endpoint (src-tauri/src/sync/auth.rs). */
function desktopScope(): string {
  const src = readFileSync("../src-tauri/src/sync/auth.rs", "utf8");
  const m = src.match(/append_pair\("scope", "([^"]+)"\)/);
  if (!m) throw new Error("no scope found in src-tauri/src/sync/auth.rs");
  return m[1];
}

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          DESKTOP_SCOPE: desktopScope(),
          // Tests run against a local origin, not the deployed URL in wrangler.toml.
          BASE_URL: "http://127.0.0.1:8787",
          // Test-only values; real ones are Worker secrets.
          BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0",
          GITHUB_CLIENT_ID: "gh-test",
          GITHUB_CLIENT_SECRET: "gh-test-secret",
          GOOGLE_CLIENT_ID: "google-test",
          GOOGLE_CLIENT_SECRET: "google-test-secret",
          RESEND_API_KEY: "re_test",
          LEMONSQUEEZY_API_KEY: "ls_test",
          LEMONSQUEEZY_WEBHOOK_SECRET: "whsec_test",
          LEMONSQUEEZY_STORE_ID: "1",
          LEMONSQUEEZY_VARIANT_MONTHLY: "11",
          LEMONSQUEEZY_VARIANT_YEARLY: "12",
        },
      },
    }),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
}));
