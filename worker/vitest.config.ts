/**
 * Vitest config: tests run inside the Workers runtime (Miniflare) with the
 * bindings from wrangler.toml, each test file with isolated storage.
 */
import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.toml" } })],
});
