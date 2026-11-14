import { defineConfig, devices } from "@playwright/test";

// The onboarding story against the Vite dev server with the MSW simulator (autoplay), at desktop and phone widths.
export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:5179", trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Desktop Chrome"], viewport: { width: 375, height: 812 }, hasTouch: true } },
  ],
  webServer: { command: "pnpm exec vite --port 5179 --strictPort", url: "http://localhost:5179", reuseExistingServer: false, timeout: 30_000 },
});
