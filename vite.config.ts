/**
 * Vite config for the Tauri webview: React + Tailwind plugins, a fixed dev
 * port that Tauri expects, and Vitest settings.
 */
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import process from "node:process";
import { fileURLToPath } from "node:url";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: [react(), tailwindcss()],
  // Keep Rust compiler errors visible in the terminal.
  clearScreen: false,
  // Logos stay real files (not data: URLs) so <img src> names them.
  build: { assetsInlineLimit: (file) => (file.endsWith(".svg") ? false : undefined) },
  server: {
    // Tauri's devUrl points at this port; fail instead of silently moving.
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    // The Rust side is rebuilt by Tauri, not by Vite.
    watch: { ignored: ["**/src-tauri/**"] },
  },
  test: {
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"],
    // Components need a DOM; the plain-logic tests run in it just as well.
    environment: "jsdom",
    setupFiles: ["src/test/setup.ts"],
  },
});
