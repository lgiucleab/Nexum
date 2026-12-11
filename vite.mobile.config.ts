/**
 * Vite config for the phone app (`src/mobile`): built into the sync Worker's
 * static assets, served at `/m/`. Deploying the Worker publishes it.
 */
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  root: "src/mobile",
  base: "/m/",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../../worker/public/m",
    emptyOutDir: true,
    // Top-level await reads the stored pairing key before the first render.
    target: "es2022",
    // One ~200 KB gzipped bundle (React, Markdown, the chat) is fine for this page.
    chunkSizeWarningLimit: 700,
  },
});
