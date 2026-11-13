// Runner configuration: the process environment, then ~/.config/esp-auto/runner.env (KEY=VALUE lines, # comments).
// Real environment variables win over the file. The internal token can also come from a token file
// (INTERNAL_TOKEN_FILE, default ~/.config/esp-auto/internal-token). Nothing here ever logs the token.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The deployed Worker (cloud/wrangler.jsonc vars.HUB_BASE_URL). */
export const DEFAULT_HUB_BASE_URL = "https://esp-auto.mathew.workers.dev";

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
  const envFile = join(home, ".config", "esp-auto", "runner.env");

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

  const hubBaseUrl = (get("HUB_BASE_URL") ?? DEFAULT_HUB_BASE_URL).replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]+/.test(hubBaseUrl)) return { ok: false, error: `HUB_BASE_URL must be an http(s) URL, got "${hubBaseUrl}"` };

  let internalToken = get("INTERNAL_TOKEN");
  let tokenSource = procEnv.INTERNAL_TOKEN?.trim() ? "INTERNAL_TOKEN (environment)" : `INTERNAL_TOKEN (${envFile})`;
  if (!internalToken) {
    const tokenFile = expandHome(get("INTERNAL_TOKEN_FILE") ?? join(home, ".config", "esp-auto", "internal-token"), home);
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
