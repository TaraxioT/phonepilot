// Cloudflare: `cf` (the Cloudflare CLI; its login covers domains and Access) for the account API, and the checkout's
// own wrangler for the Worker, D1, R2 and secrets. Both sign in through the browser; nothing here stores a token.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, tail, which, type RunResult } from "./exec.ts";
import { UserError } from "./ui.ts";

const CF_NPM = "cf@1.0.0-rc.6";

let cfResolved: { cmd: string; pre: string[] } | null = null;

/** The Cloudflare `cf` CLI: the installed one if it is Cloudflare's (Cloud Foundry also ships a `cf`), else via npx. */
export async function cfCommand(): Promise<{ cmd: string; pre: string[] }> {
  if (cfResolved) return cfResolved;
  if (which("cf")) {
    const v = await run("cf", ["--version"]);
    if (/cloudflare|cf · v/i.test(v.stdout + v.stderr)) return (cfResolved = { cmd: "cf", pre: [] });
  }
  return (cfResolved = { cmd: "npx", pre: ["-y", CF_NPM] });
}

export async function cfRun(args: string[], accountId?: string, opts: { inherit?: boolean } = {}): Promise<RunResult> {
  const { cmd, pre } = await cfCommand();
  return run(cmd, [...pre, ...args], { env: accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}, inherit: opts.inherit });
}

async function cfJson<T>(args: string[], accountId?: string): Promise<T> {
  const r = await cfRun(args, accountId);
  if (r.code !== 0) throw new UserError(`Cloudflare said no to \`cf ${args.slice(0, 4).join(" ")}\``, tail(r, 6));
  const start = r.stdout.search(/[[{]/);
  if (start < 0) throw new UserError(`Unexpected answer from \`cf ${args.slice(0, 4).join(" ")}\``, tail(r, 6));
  return JSON.parse(r.stdout.slice(start)) as T;
}

export interface Account { id: string; name: string }

export async function cfWhoami(): Promise<{ authenticated: boolean; email?: string; accounts: Account[] }> {
  const r = await cfRun(["auth", "whoami"]);
  const start = r.stdout.indexOf("{");
  if (r.code !== 0 || start < 0) return { authenticated: false, accounts: [] };
  try {
    const d = JSON.parse(r.stdout.slice(start)) as { authenticated?: boolean; tokenValid?: boolean; email?: string; accounts?: Account[] };
    return { authenticated: !!d.authenticated && d.tokenValid !== false, email: d.email, accounts: (d.accounts ?? []).map((a) => ({ id: a.id, name: a.name })) };
  } catch {
    return { authenticated: false, accounts: [] };
  }
}

export const cfLogin = () => cfRun(["auth", "login"], undefined, { inherit: true });

export interface Zone { id: string; name: string; status: string }

export async function listZones(accountId: string): Promise<Zone[]> {
  const zones = await cfJson<Zone[]>(["zones", "list", "--account-id", accountId, "--per-page", "50"], accountId);
  return zones.filter((z) => z.status === "active" || z.status === "pending").sort((a, b) => a.name.localeCompare(b.name));
}

export async function dnsRecordsNamed(accountId: string, zoneId: string, name: string): Promise<{ type: string; content: string }[]> {
  try {
    return await cfJson(["dns", "records", "list", "--zone", zoneId, "--name-exact", name], accountId);
  } catch {
    return [];
  }
}

// ── Access ────────────────────────────────────────────────────────────────────

export async function accessOrg(accountId: string): Promise<{ auth_domain: string } | null> {
  const r = await cfRun(["zero-trust", "organization", "get"], accountId);
  const start = r.stdout.indexOf("{");
  if (r.code !== 0 || start < 0) return null;
  const d = JSON.parse(r.stdout.slice(start)) as { auth_domain?: string };
  return d.auth_domain ? { auth_domain: d.auth_domain } : null;
}

export async function createAccessOrg(accountId: string, team: string): Promise<string> {
  const auth = `${team}.cloudflareaccess.com`;
  await cfJson(["zero-trust", "organization", "create", "--body", JSON.stringify({ name: auth, auth_domain: auth })], accountId);
  return auth;
}

/** Sign-in by emailed one-time code, the login method that needs no other identity provider. */
export async function ensureOneTimePin(accountId: string): Promise<void> {
  const idps = await cfJson<{ type: string }[]>(["zero-trust", "identity-providers", "list"], accountId);
  if (idps.some((i) => i.type === "onetimepin")) return;
  await cfJson(["zero-trust", "identity-providers", "create", "--body", JSON.stringify({ name: "One-time PIN", type: "onetimepin", config: {} })], accountId);
}

export interface AccessApp { id: string; name: string; domain?: string; aud: string }

export const listAccessApps = (accountId: string) => cfJson<AccessApp[]>(["zero-trust", "access", "applications", "list"], accountId);

/** Paths the phones, the Keyboard, the AI on your Mac and the public pairing page use; each checks its own token. */
export const PUBLIC_PATHS = [
  "/ws/*", "/internal/*", "/hooks/*", "/app/*", "/pair",
  "/.well-known/assetlinks.json", "/.well-known/apple-app-site-association",
  "/assets/*", "/favicon.svg", "/apple-touch-icon.png", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png",
];

export function accessBodies(hostname: string, emails: string[], workerName: string) {
  const site = {
    name: workerName === "phonepilot" ? "Phonepilot" : `Phonepilot (${workerName})`,
    type: "self_hosted",
    domain: hostname,
    destinations: [{ type: "public", uri: hostname }],
    session_duration: "720h",
    app_launcher_visible: true,
    policies: [{ name: "Phonepilot owners", decision: "allow", include: emails.map((email) => ({ email: { email } })) }],
  };
  const devices = {
    name: `${site.name} devices and machine routes (bypass)`,
    type: "self_hosted",
    domain: `${hostname}${PUBLIC_PATHS[0]}`,
    destinations: PUBLIC_PATHS.map((path) => ({ type: "public", uri: `${hostname}${path}` })),
    session_duration: "24h",
    app_launcher_visible: false,
    policies: [{ name: "Devices check their own tokens", decision: "bypass", include: [{ everyone: {} }] }],
  };
  return { site, devices };
}

/** Creates or updates both Access applications for the hub's hostname. Returns the website app's AUD tag and the ids. */
export async function upsertAccess(accountId: string, hostname: string, emails: string[], workerName: string): Promise<{ aud: string; ids: string[] }> {
  const existing = await listAccessApps(accountId);
  const { site, devices } = accessBodies(hostname, emails, workerName);
  const ids: string[] = [];
  let aud = "";
  for (const body of [site, devices]) {
    const found = existing.find((a) => a.domain === body.domain);
    const app = found
      ? await cfJson<AccessApp>(["zero-trust", "access", "applications", "update", found.id, "--body", JSON.stringify(body)], accountId)
      : await cfJson<AccessApp>(["zero-trust", "access", "applications", "create", "--body", JSON.stringify(body)], accountId);
    ids.push(app.id);
    if (body === site) aud = app.aud;
  }
  return { aud, ids };
}

// ── wrangler ──────────────────────────────────────────────────────────────────

export function wranglerCommand(root: string): { cmd: string; pre: string[] } {
  const local = join(root, "cloud", "node_modules", ".bin", "wrangler");
  return existsSync(local) ? { cmd: local, pre: [] } : { cmd: "npx", pre: ["-y", "wrangler@4"] };
}

export function wrangler(root: string, accountId: string | undefined, args: string[], opts: { onLine?: (l: string) => void; inherit?: boolean; input?: string } = {}) {
  const { cmd, pre } = wranglerCommand(root);
  return run(cmd, [...pre, ...args], {
    cwd: join(root, "cloud"),
    env: { ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}), WRANGLER_SEND_METRICS: "false", CI: opts.inherit ? undefined : "1" },
    ...opts,
  });
}

export async function wranglerWhoami(root: string): Promise<{ loggedIn: boolean; email?: string; accounts: Account[] }> {
  const r = await wrangler(root, undefined, ["whoami", "--json"]);
  try {
    const d = JSON.parse(r.stdout.slice(r.stdout.indexOf("{"))) as { loggedIn: boolean; email?: string; accounts?: Account[] };
    return { loggedIn: d.loggedIn, email: d.email, accounts: d.accounts ?? [] };
  } catch {
    return { loggedIn: false, accounts: [] };
  }
}

export const wranglerLogin = (root: string) => wrangler(root, undefined, ["login"], { inherit: true });

export async function listD1(root: string, accountId: string): Promise<{ uuid: string; name: string }[]> {
  const r = await wrangler(root, accountId, ["d1", "list", "--json"]);
  if (r.code !== 0) throw new UserError("Couldn't list your D1 databases", tail(r, 6));
  return JSON.parse(r.stdout.slice(r.stdout.indexOf("["))) as { uuid: string; name: string }[];
}

export async function ensureD1(root: string, accountId: string, name: string): Promise<string> {
  const found = (await listD1(root, accountId)).find((d) => d.name === name);
  if (found) return found.uuid;
  const r = await wrangler(root, accountId, ["d1", "create", name]);
  if (r.code !== 0) throw new UserError(`Couldn't create the D1 database "${name}"`, tail(r, 6));
  const made = (await listD1(root, accountId)).find((d) => d.name === name);
  if (!made) throw new UserError(`D1 database "${name}" was created but can't be found`);
  return made.uuid;
}

export async function ensureR2(root: string, accountId: string, bucket: string): Promise<void> {
  const r = await wrangler(root, accountId, ["r2", "bucket", "create", bucket]);
  if (r.code === 0 || /already exists|already own/i.test(r.stdout + r.stderr)) return;
  if (/enable R2|R2 is not enabled|10042/i.test(r.stdout + r.stderr)) {
    throw new UserError("R2 isn't turned on for this Cloudflare account yet.", "Open https://dash.cloudflare.com/?to=/:account/r2/overview, turn on R2 (the free tier is enough; Cloudflare asks for a payment method), then run this again.");
  }
  throw new UserError(`Couldn't create the R2 bucket "${bucket}"`, tail(r, 6));
}

/** Runs `fn` with a 0600 JSON secrets file that is removed afterwards. */
export async function withSecretsFile<T>(secrets: Record<string, string>, fn: (file: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "phonepilot-"));
  const file = join(dir, "secrets.json");
  writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
  try {
    return await fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** URLs wrangler printed after a deploy (custom domain or workers.dev). */
export function deployedUrls(output: string): string[] {
  const urls = new Set<string>();
  for (const m of output.matchAll(/https:\/\/[a-z0-9.-]+\.workers\.dev/g)) urls.add(m[0]);
  for (const m of output.matchAll(/^\s*([a-z0-9.-]+\.[a-z]{2,}) \(custom domain\)/gm)) urls.add(`https://${m[1]}`);
  return [...urls];
}

/** How many AI tasks are running right now (a deploy restarts the hub and would cut them off). */
export async function liveRuns(root: string, accountId: string, deployConfig: string): Promise<number | null> {
  const r = await wrangler(root, accountId, ["d1", "execute", "DB", "--remote", "-c", deployConfig, "--json", "--command", "SELECT COUNT(*) AS n FROM runs WHERE status = 'running'"]);
  if (r.code !== 0) return null;
  try {
    const d = JSON.parse(r.stdout.slice(r.stdout.indexOf("["))) as { results: { n: number }[] }[];
    return d[0]?.results[0]?.n ?? 0;
  } catch {
    return null;
  }
}
