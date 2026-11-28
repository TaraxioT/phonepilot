// Builds cloud/wrangler.deploy.json (git-ignored) from the tracked cloud/wrangler.jsonc and this person's settings.
// The tracked file stays generic (local dev and tests); everything account-specific is layered on here.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, type ParseError } from "jsonc-parser";
import type { PhonepilotConfig } from "./config.ts";

export const DEPLOY_CONFIG = "wrangler.deploy.json";

type Json = Record<string, any>;

export function readTemplate(root: string): Json {
  const errors: ParseError[] = [];
  const json = parse(readFileSync(join(root, "cloud", "wrangler.jsonc"), "utf8"), errors, { allowTrailingComma: true }) as Json;
  if (errors.length) throw new Error(`cloud/wrangler.jsonc could not be read (${errors.length} parse errors)`);
  return json;
}

/** Pure: the template plus the deploy settings. */
export function deployConfig(template: Json, cfg: PhonepilotConfig): Json {
  const hub = cfg.hub;
  if (!hub || !cfg.cloudflare) throw new Error("hub settings missing");
  const out: Json = structuredClone(template);
  out.name = hub.workerName;
  out.account_id = cfg.cloudflare.accountId;

  const apple = cfg.apple ? [`${cfg.apple.teamId}.${cfg.apple.bundlePrefix}.phonebridge`] : [];
  out.vars = {
    ...(out.vars ?? {}),
    HUB_BASE_URL: hub.url ?? (hub.hostname ? `https://${hub.hostname}` : ""),
    APPLE_APP_IDS: apple.join(","),
    ANDROID_PACKAGE: cfg.android?.applicationId ?? "",
    ANDROID_CERT_SHA256: (cfg.android?.certSha256 ?? []).join(","),
  };

  if (hub.hostname) {
    // A custom domain only: no second, unlisted workers.dev address and no preview URLs next to it.
    out.routes = [{ pattern: hub.hostname, custom_domain: true }];
    out.workers_dev = false;
    out.preview_urls = false;
  } else {
    delete out.routes;
    out.workers_dev = true;
  }

  out.d1_databases = (out.d1_databases ?? []).map((d: Json) => (d.binding === "DB" ? { ...d, database_name: hub.d1.name, database_id: hub.d1.id } : d));
  out.r2_buckets = (out.r2_buckets ?? []).map((b: Json) => (b.binding === "FRAMES" ? { ...b, bucket_name: hub.r2Bucket } : b));
  out.workflows = (out.workflows ?? []).map((w: Json) => (w.binding === "RECIPE_RUN" ? { ...w, name: hub.workflowName } : w));
  delete out.$schema;
  return out;
}

export function writeDeployConfig(root: string, cfg: PhonepilotConfig): string {
  const file = join(root, "cloud", DEPLOY_CONFIG);
  const body = deployConfig(readTemplate(root), cfg);
  // Plain JSON (no comment): generated from wrangler.jsonc + ../phonepilot.config.json by `phonepilot deploy`.
  writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
  return file;
}

/** DNS label rules for the subdomain prompt: letters, digits and inner hyphens, 1–63 chars. */
export function validLabel(s: string): boolean {
  return /^(?!-)[a-z0-9-]{1,63}(?<!-)$/.test(s);
}

/** Worker names: lowercase letters, digits, hyphens; up to 63 chars. */
export function validWorkerName(s: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s);
}

/** "georgekm.com" + "phonepilot" → "com.georgekm.phonepilot" (a bundle id prefix nobody else is likely to own). */
export function reverseDomainPrefix(hostname: string | null, fallback = "dev.phonepilot.local"): string {
  if (!hostname) return fallback;
  const parts = hostname.toLowerCase().split(".").filter(Boolean).map((p) => p.replace(/[^a-z0-9]/g, ""));
  if (parts.length < 2) return fallback;
  const id = parts.reverse().filter(Boolean);
  if (/^[0-9]/.test(id[0] ?? "")) return fallback;
  return id.join(".");
}
