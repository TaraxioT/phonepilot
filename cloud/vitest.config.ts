import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // Test-only values for the secrets in wrangler.jsonc, plus the D1 migrations test/setup.ts applies.
        bindings: {
          INTERNAL_TOKEN: "test-internal-token",
          ACCESS_TEAM_DOMAIN: "esp-auto-test.cloudflareaccess.com",
          ACCESS_AUD: "test-access-aud",
          ANTHROPIC_API_KEY: "test-anthropic-key",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    })),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
});
