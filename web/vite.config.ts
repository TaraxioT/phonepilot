import react from "@vitejs/plugin-react";
import { msw } from "msw/vite";
import { defineConfig } from "vitest/config";

// `vite build` writes the app to web/dist, served by the Worker's ASSETS binding. web/dist is build output and
// git-ignored; the cloud package creates a placeholder there when it is missing.
export default defineConfig({
  plugins: [react(), msw()],
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: {
    port: 5178,
    strictPort: true,
    // With VITE_MOCKS=0 the app talks to a local `wrangler dev` (cloud/, port 8787). The website only calls /api/*,
    // including each phone's UI socket (WS /api/phones/:phoneId/ws); /app, /ws, /internal and /hooks are for the
    // phones, the Clicker and the runner.
    proxy: { "/api": { target: "http://localhost:8787", ws: true } },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    include: ["test/**/*.test.{ts,tsx}"],
    css: false,
  },
});
