// Runner configuration: the process environment, then <config dir>/runner.env (KEY=VALUE lines, # comments).
// Real environment variables win over the file. HUB_BASE_URL (your hub, e.g. https://phonepilot.example.com) is required:
// there is no default hub. The internal token can also come from a token file
// (INTERNAL_TOKEN_FILE, default <config dir>/internal-token). Nothing here ever logs the token.
// The config dir is ~/.config/phonepilot, or ~/.config/esp-auto (its name before the rename to Phonepilot) while only
// that one exists: configDir().
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The settings folder's name under ~/.config, and its name before the rename to Phonepilot (2026-11-29). */
export const CONFIG_DIR_NAME = "phonepilot";
export const LEGACY_CONFIG_DIR_NAME = "esp-auto";

/**
 * Where the runner keeps runner.env, internal-token and chats.json: ~/.config/phonepilot, or ~/.config/esp-auto when
 * ~/.config/phonepilot does not exist and ~/.config/esp-auto does (an install from before the rename keeps working
 * untouched). When both exist the new one wins. agent/scripts/install-runner.sh uses the same rule.
 */
export function configDir(home: string = homedir(), exists: (path: string) => boolean = existsSync): string {
  const dir = join(home, ".config", CONFIG_DIR_NAME);
  const legacy = join(home, ".config", LEGACY_CONFIG_DIR_NAME);
  return !exists(dir) && exists(legacy) ? legacy : dir;
}

export interface RunnerConfig {
  hubBaseUrl: string;
  internalToken: string;
  /** Where the token came from, for the startup log (never the value). */
  tokenSource: string;
  workspace: string;
  /** Present when an env file was read. */
  envFile?: string;
  /** Environment for the run code: the process env over the file's values (AGENT_MODEL, REQUIRE_APPROVALS, …). */
  env: Record<string, string>;
  /** ANTHROPIC_API_KEY was set (env or file); it is ignored. */
  apiKeyIgnored: boolean;
}

/** The config error when no hub is configured (env or runner.env). */
export const HUB_BASE_URL_MISSING = "HUB_BASE_URL isn't set. Run `npx phonepilot runner` (it writes ~/.config/phonepilot/runner.env), "
  + "or add HUB_BASE_URL=https://… there yourself.";

export type ConfigResult = { ok: true; config: RunnerConfig } | { ok: false; error: string };

/** KEY=VALUE per line; blank lines and # comments skipped; optional `export `; matching single/double quotes stripped. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2]!;
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted) value = quoted[2]!;
    else value = value.replace(/\s+#.*$/, "").trim();
    out[m[1]!] = value;
  }
  return out;
}

export interface LoadConfigOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Returns the file's text, or undefined when it does not exist. */
  readFile?: (path: string) => string | undefined;
  /** Whether a folder exists (configDir's fallback to the folder from before the rename). Default: fs.existsSync. */
  exists?: (path: string) => boolean;
  defaultWorkspace: string;
}

const readIfExists = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
};

const expandHome = (p: string, home: string): string => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p);

export function loadConfig(opts: LoadConfigOptions): ConfigResult {
  const procEnv = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const read = opts.readFile ?? readIfExists;
  const dir = configDir(home, opts.exists ?? existsSync);
  const envFile = join(dir, "runner.env");

  let fileEnv: Record<string, string> = {};
  let fileRead = false;
  try {
    const text = read(envFile);
    if (text !== undefined) {
      fileEnv = parseEnvFile(text);
      fileRead = true;
    }
  } catch (e) {
    return { ok: false, error: `cannot read ${envFile}: ${e instanceof Error ? e.message : e}` };
  }

  const env: Record<string, string> = { ...fileEnv };
  for (const [k, v] of Object.entries(procEnv)) if (v !== undefined && v !== "") env[k] = v;
  const get = (k: string): string | undefined => env[k]?.trim() || undefined;

  const rawHub = get("HUB_BASE_URL");
  if (!rawHub) return { ok: false, error: HUB_BASE_URL_MISSING };
  const hubBaseUrl = rawHub.replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]+/.test(hubBaseUrl)) return { ok: false, error: `HUB_BASE_URL must be an http(s) URL, got "${hubBaseUrl}"` };

  let internalToken = get("INTERNAL_TOKEN");
  let tokenSource = procEnv.INTERNAL_TOKEN?.trim() ? "INTERNAL_TOKEN (environment)" : `INTERNAL_TOKEN (${envFile})`;
  if (!internalToken) {
    const tokenFile = expandHome(get("INTERNAL_TOKEN_FILE") ?? join(dir, "internal-token"), home);
    let text: string | undefined;
    try {
      text = read(tokenFile);
    } catch (e) {
      return { ok: false, error: `cannot read the internal token file ${tokenFile}: ${e instanceof Error ? e.message : e}` };
    }
    internalToken = text?.trim() || undefined;
    tokenSource = tokenFile;
    if (!internalToken) {
      return {
        ok: false,
        error: `INTERNAL_TOKEN is not set: put it in the environment, in ${envFile}, or in ${tokenFile}` +
          `${text === undefined ? " (missing)" : " (empty)"}. It must match the Worker's INTERNAL_TOKEN secret.`,
      };
    }
  }

  const workspace = expandHome(get("AGENT_WORKSPACE") ?? opts.defaultWorkspace, home);
  return {
    ok: true,
    config: {
      hubBaseUrl, internalToken, tokenSource, workspace, env,
      apiKeyIgnored: Boolean(get("ANTHROPIC_API_KEY")),
      ...(fileRead ? { envFile } : {}),
    },
  };
}
