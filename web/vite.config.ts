import react from "@vitejs/plugin-react";
import { msw } from "msw/vite";
import { defineConfig } from "vitest/config";

// `vite build` writes the app to web/dist, served by the Worker's ASSETS binding. It overwrites the tracked
// placeholder web/dist/index.html in place; restore it with `git checkout web/dist/index.html` before committing.
export default defineConfig({
  plugins: [react(), msw()],
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: { port: 5178, strictPort: true },
  test: {
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    include: ["test/**/*.test.{ts,tsx}"],
    css: false,
  },
});
