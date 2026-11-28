import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accessBodies, deployedUrls, PUBLIC_PATHS } from "../src/cloudflare.ts";
import { envFile, setEnvValue } from "../src/config.ts";
import { deployConfig, reverseDomainPrefix, validLabel, validWorkerName } from "../src/wranglerConfig.ts";
import type { PhonepilotConfig } from "../src/config.ts";

const template = {
  $schema: "node_modules/wrangler/config-schema.json",
  name: "phonepilot",
  main: "src/index.ts",
  vars: { HUB_BASE_URL: "http://localhost:8787" },
  d1_databases: [{ binding: "DB", database_name: "phonepilot", database_id: "00000000-0000-0000-0000-000000000000", migrations_dir: "migrations" }],
  r2_buckets: [{ binding: "FRAMES", bucket_name: "phonepilot-frames" }],
  workflows: [{ name: "phonepilot-recipe-run", binding: "RECIPE_RUN", class_name: "RecipeRunWorkflow" }],
};

const cfg: PhonepilotConfig = {
  version: 1,
  cloudflare: { accountId: "acc123" },
  hub: { workerName: "pp", hostname: "pp.example.com", zone: "example.com", d1: { name: "esp-auto", id: "db-1" }, r2Bucket: "pp-frames", workflowName: "pp-recipe-run" },
  apple: { teamId: "ABCDE12345", bundlePrefix: "com.example.pp" },
  android: { applicationId: "com.example.pp", certSha256: ["AA:BB", "CC:DD"] },
};

describe("deployConfig", () => {
  it("layers the account, domain and resources onto the template", () => {
    const out = deployConfig(template, cfg);
    expect(out).toMatchObject({
      name: "pp",
      account_id: "acc123",
      routes: [{ pattern: "pp.example.com", custom_domain: true }],
      workers_dev: false,
      preview_urls: false,
      vars: { HUB_BASE_URL: "https://pp.example.com", APPLE_APP_IDS: "ABCDE12345.com.example.pp.phonebridge", ANDROID_PACKAGE: "com.example.pp", ANDROID_CERT_SHA256: "AA:BB,CC:DD" },
      d1_databases: [{ binding: "DB", database_name: "esp-auto", database_id: "db-1", migrations_dir: "migrations" }],
      r2_buckets: [{ binding: "FRAMES", bucket_name: "pp-frames" }],
      workflows: [{ name: "pp-recipe-run", binding: "RECIPE_RUN", class_name: "RecipeRunWorkflow" }],
    });
    expect(out.$schema).toBeUndefined();
    expect(template.name).toBe("phonepilot");
  });

  it("uses workers.dev when there is no domain", () => {
    const out = deployConfig(template, { ...cfg, hub: { ...cfg.hub!, hostname: null, zone: null, url: "https://pp.me.workers.dev" } });
    expect(out.routes).toBeUndefined();
    expect(out.workers_dev).toBe(true);
    expect(out.vars.HUB_BASE_URL).toBe("https://pp.me.workers.dev");
  });
});

describe("accessBodies", () => {
  it("protects the site for the listed emails and bypasses every device path", () => {
    const { site, devices } = accessBodies("pp.example.com", ["a@b.co"], "phonepilot");
    expect(site.destinations).toEqual([{ type: "public", uri: "pp.example.com" }]);
    expect(site.policies[0]).toMatchObject({ decision: "allow", include: [{ email: { email: "a@b.co" } }] });
    expect(devices.destinations.map((d) => d.uri)).toEqual(PUBLIC_PATHS.map((path) => `pp.example.com${path}`));
    expect(devices.policies[0]!.decision).toBe("bypass");
    for (const path of ["/ws/*", "/app/*", "/internal/*", "/hooks/*", "/pair", "/assets/*"]) expect(PUBLIC_PATHS).toContain(path);
    expect(PUBLIC_PATHS.some((path) => path.startsWith("/api"))).toBe(false);
  });
});

describe("deployedUrls", () => {
  it("finds workers.dev and custom domain addresses in wrangler's output", () => {
    const out = "Deployed phonepilot triggers (1.2 sec)\n  https://phonepilot.me.workers.dev\n  phonepilot.example.com (custom domain)\n  schedule: * * * * *";
    expect(deployedUrls(out)).toEqual(["https://phonepilot.me.workers.dev", "https://phonepilot.example.com"]);
  });
});

describe("validation helpers", () => {
  it("checks labels, worker names and bundle prefixes", () => {
    expect(validLabel("phonepilot")).toBe(true);
    expect(validLabel("-x")).toBe(false);
    expect(validWorkerName("phone-pilot")).toBe(true);
    expect(validWorkerName("Phone")).toBe(false);
    expect(reverseDomainPrefix("phonepilot.georgekm.com")).toBe("com.georgekm.phonepilot");
    expect(reverseDomainPrefix(null)).toBe("dev.phonepilot.local");
  });
});

describe("setEnvValue", () => {
  const home = process.env.HOME;
  beforeEach(() => {
    process.env.HOME = mkdtempSync(join(tmpdir(), "pp-home-"));
  });
  afterEach(() => {
    process.env.HOME = home;
  });

  it("adds a key, then replaces it in place, keeping comments", () => {
    setEnvValue("HUB_BASE_URL", "https://a.example");
    setEnvValue("AGENT_MODEL", "x");
    setEnvValue("HUB_BASE_URL", "https://b.example");
    const text = readFileSync(envFile(), "utf8");
    expect(text).toContain("# Phonepilot runner settings");
    expect(text.match(/HUB_BASE_URL=/g)).toHaveLength(1);
    expect(text).toContain("HUB_BASE_URL=https://b.example");
    expect(text).toContain("AGENT_MODEL=x");
  });
});

describe("PlatformIO's Python", () => {
  it("accepts 3.10 to 3.14 only (the ESP32 platform refuses the rest)", async () => {
    const { pythonSupported } = await import("../src/pio.ts");
    expect(["3.10", "3.12", "3.14"].map(pythonSupported)).toEqual([true, true, true]);
    expect(["3.9", "3.15", "4.0", null].map((v) => pythonSupported(v))).toEqual([false, false, false, false]);
  });
});

describe("PlatformIO's interpreter", () => {
  it("reads a plain shebang and pip/uv's /bin/sh trampoline", async () => {
    const { interpretersOf } = await import("../src/pio.ts");
    expect(interpretersOf("/nowhere/bin/pio", "#!/opt/py/bin/python3.13\nimport sys")).toEqual(["/opt/py/bin/python3.13"]);
    expect(interpretersOf("/nowhere/bin/pio", "#!/bin/sh\n'''exec' '/long path/bin/python' \"$0\" \"$@\"\n' '''")).toEqual(["/long path/bin/python"]);
    expect(interpretersOf("/nowhere/bin/pio", "#!/usr/bin/env python3")).toEqual(["python3"]);
  });
});

describe("PlatformIO Core's version", () => {
  it("needs a plain 6.2.0 or newer; a suffixed build like 6.2.0.post1 is refused by the ESP32 platform", async () => {
    const { pioVersionOk } = await import("../src/pio.ts");
    expect(["6.2.0", "6.3.1", "7.0.0"].map(pioVersionOk)).toEqual([true, true, true]);
    expect(["6.2.0.post1", "6.1.18", "6.2.0rc1", null].map((v) => pioVersionOk(v))).toEqual([false, false, false, false]);
  });
});

describe("stageFirmware", () => {
  it("copies the packaged firmware, or downloads it from jsDelivr and checks every checksum", async () => {
    const { createHash } = await import("node:crypto");
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } = await import("node:fs");
    const { stageFirmware } = await import("../src/firmware.ts");
    const dir = mkdtempSync(join(tmpdir(), "pp-fw-"));
    const bytes = new Uint8Array([1, 2, 3]);
    const manifest = { version: "0.3.7", flashMode: "dio", flashFreq: "80m", boards: { s3_4mb: { name: "x", flashSize: "4MB", parts: [{ file: "s3_4mb/firmware.bin", offset: 65536, sha256: createHash("sha256").update(bytes).digest("hex") }] } } };

    const local = join(dir, "pkg");
    mkdirSync(join(local, "s3_4mb"), { recursive: true });
    writeFileSync(join(local, "manifest.json"), JSON.stringify(manifest));
    writeFileSync(join(local, "s3_4mb", "firmware.bin"), bytes);
    expect(await stageFirmware(join(dir, "a"), "0.2.0", { local })).toEqual({ version: "0.3.7", from: "this package" });
    expect(existsSync(join(dir, "a", "s3_4mb", "firmware.bin"))).toBe(true);

    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      return url.endsWith("manifest.json") ? new Response(JSON.stringify(manifest)) : new Response(bytes);
    }) as typeof fetch;
    expect(await stageFirmware(join(dir, "b"), "0.2.0", { local: join(dir, "none"), fetchFn })).toEqual({ version: "0.3.7", from: "the published npm package" });
    expect(urls[0]).toBe("https://cdn.jsdelivr.net/npm/phonepilot@0.2.0/firmware/manifest.json");
    expect(JSON.parse(readFileSync(join(dir, "b", "manifest.json"), "utf8")).version).toBe("0.3.7");

    const bad = (async (url: string) => (url.endsWith("manifest.json") ? new Response(JSON.stringify(manifest)) : new Response(new Uint8Array([9])))) as typeof fetch;
    await expect(stageFirmware(join(dir, "c"), "dev", { local: join(dir, "none"), fetchFn: bad })).rejects.toThrow(/checksum/);
  });
});
