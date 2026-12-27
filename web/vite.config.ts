/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

// `npm run dev` serves the UI with hot reload and sends API calls to a
// marekvs-ui server on :8080 (MAREKVS_UI_DEV_API to change it).
const api = process.env.MAREKVS_UI_DEV_API ?? "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [solid()],
  server: {
    port: 5173,
    proxy: { "/marekvs.ui.v1.": { target: api, changeOrigin: false } },
  },
  // Unit tests cover plain functions; no DOM needed.
  test: { environment: "node", include: ["src/**/*.test.ts"] },
  build: {
    target: "es2022",
    cssMinify: true,
    reportCompressedSize: true,
    chunkSizeWarningLimit: 400,
  },
});
