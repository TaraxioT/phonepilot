// What setup learned, kept in <checkout>/phonepilot.config.json (git-ignored). Secrets never go here: the internal
// token lives in ~/.config/phonepilot/internal-token (0600) and in the Worker's secrets.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface PhonepilotConfig {
  version: 1;
  cloudflare?: { accountId: string; accountName?: string };
  hub?: {
    workerName: string;
    /** Custom domain host, e.g. phonepilot.example.com; null = the workers.dev address. */
    hostname: string | null;
    zone: string | null;
    /** https://… once known (after the first deploy for workers.dev). */
    url?: string;
    d1: { name: string; id: string };
    r2Bucket: string;
    workflowName: string;
  };
  access?: { teamDomain: string; aud: string[]; emails: string[]; appIds: string[] };
  apple?: { teamId: string; bundlePrefix: string };
  android?: { applicationId: string; certSha256: string[] };
}

export const CONFIG_FILE = "phonepilot.config.json";

export function loadConfig(root: string): PhonepilotConfig {
  const file = join(root, CONFIG_FILE);
  if (!existsSync(file)) return { version: 1 };
  return { version: 1, ...(JSON.parse(readFileSync(file, "utf8")) as Partial<PhonepilotConfig>) };
}

export function saveConfig(root: string, cfg: PhonepilotConfig): void {
  writeFileSync(join(root, CONFIG_FILE), JSON.stringify(cfg, null, 2) + "\n");
}

let migrated = false;

/** ~/.config/phonepilot. A pre-rename ~/.config/esp-auto is copied over once (token, settings, chats), so the runner
 *  and this CLI agree on one place; the old folder is left as it was. */
export function runnerDir(): string {
  const dir = join(homedir(), ".config", "phonepilot");
  if (!migrated) {
    migrated = true;
    const legacy = join(homedir(), ".config", "esp-auto");
    if (!existsSync(dir) && existsSync(legacy)) {
      cpSync(legacy, dir, { recursive: true, preserveTimestamps: true });
      chmodSync(dir, 0o700);
    }
  }
  return dir;
}

export const tokenFile = () => join(runnerDir(), "internal-token");
export const envFile = () => join(runnerDir(), "runner.env");

export function readToken(): string | null {
  try {
    const t = readFileSync(tokenFile(), "utf8").trim();
    return t || null;
  } catch {
    return null;
  }
}

export function writeToken(token: string): void {
  mkdirSync(runnerDir(), { recursive: true, mode: 0o700 });
  writeFileSync(tokenFile(), token + "\n", { mode: 0o600 });
  chmodSync(tokenFile(), 0o600);
}

/** Sets KEY=VALUE in runner.env, keeping every other line (and comments) as they are. */
export function setEnvValue(key: string, value: string): void {
  mkdirSync(runnerDir(), { recursive: true, mode: 0o700 });
  const file = envFile();
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : ["# Phonepilot runner settings: KEY=VALUE lines, # comments.", ""];
  const re = new RegExp(`^\\s*(export\\s+)?${key}\\s*=`);
  const at = lines.findIndex((l) => re.test(l));
  if (at >= 0) lines[at] = `${key}=${value}`;
  else {
    if (lines.length && lines[lines.length - 1] === "") lines.pop();
    lines.push(`${key}=${value}`, "");
  }
  writeFileSync(file, lines.join("\n"), { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function hubUrl(cfg: PhonepilotConfig): string | null {
  return cfg.hub?.url ?? (cfg.hub?.hostname ? `https://${cfg.hub.hostname}` : null);
}
