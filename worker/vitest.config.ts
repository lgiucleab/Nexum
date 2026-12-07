/**
 * Vitest config: tests run inside the Workers runtime (Miniflare) with the
 * bindings from wrangler.toml plus test-only secrets, and the D1 migrations
 * available to apply in `test/setup.ts`.
 */
import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          // Tests run against a local origin, not the deployed URL in wrangler.toml.
          BASE_URL: "http://127.0.0.1:8787",
          // Test-only values; real ones are Worker secrets.
          BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0",
          GITHUB_CLIENT_ID: "gh-test",
          GITHUB_CLIENT_SECRET: "gh-test-secret",
          GOOGLE_CLIENT_ID: "google-test",
          GOOGLE_CLIENT_SECRET: "google-test-secret",
        },
      },
    }),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
}));
