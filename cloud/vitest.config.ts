import { readFile } from "node:fs/promises";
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
          ACCESS_TEAM_DOMAIN: "phonepilot-test.cloudflareaccess.com",
          ACCESS_AUD: "test-access-aud",
          // The link files' vars are empty in wrangler.jsonc; tests serve them from example values (and cover empty).
          APPLE_APP_IDS: "ABCDE12345.dev.phonepilot.example.phonebridge, ,FGHIJ67890.dev.phonepilot.example.phonebridge",
          ANDROID_PACKAGE: "dev.phonepilot.app",
          ANDROID_CERT_SHA256: "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99, 11:22:33:44:55:66:77:88:99:00:AA:BB:CC:DD:EE:FF:11:22:33:44:55:66:77:88:99:00:AA:BB:CC:DD:EE:FF",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          // The phone reset script, run as-is by test/phones/reset.test.ts.
          CLEAR_PHONES_SQL: await readFile("./scripts/clear-phones.sql", "utf8"),
        },
        // A second, empty D1 for test/migrations.test.ts: it applies the migrations one by one with old data in between.
        d1Databases: { MIGRATION_DB: "migration-test-db" },
      },
    })),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
});
