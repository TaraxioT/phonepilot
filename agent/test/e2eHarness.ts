// Shared setup for the opt-in end-to-end tests (A5, X3): a Worker, a throwaway rig, sim-bridge and sim-phone.
//   local    (default)          wrangler dev on a temporary D1/R2/DO state
//   deployed (E2E_ORIGIN=https://…)  the deployed Worker and its remote D1 (cloud/wrangler.deploy.json); INTERNAL_TOKEN must match the Worker secret
// The agent authenticates with this Mac's `claude auth login` (runner.ts sdkEnv; no API key). Secrets come from the
// environment or agent/.env.e2e (gitignored): INTERNAL_TOKEN in deployed mode. Nothing here prints them.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type FakeBridge, type FakePhone, startFakeBridge, startFakePhone } from "@phonepilot/sim";

const here = fileURLToPath(new URL(".", import.meta.url));
export const agentDir = join(here, "..");
export const cloudDir = join(agentDir, "../cloud");
export const iosFrames = join(agentDir, "../tools/sim/frames/ios-home");
const envFile = join(agentDir, ".env.e2e");

export const enabled = process.env.E2E === "1";
if (enabled && existsSync(envFile)) {
  // Values already in the environment win over the file.
  const before = { ...process.env };
  process.loadEnvFile(envFile);
  Object.assign(process.env, before);
}

export const deployedOrigin = process.env.E2E_ORIGIN?.replace(/\/+$/, "");
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const token = () => randomBytes(24).toString("base64url");
export const sqlStr = (s: string) => `'${s.replaceAll("'", "''")}'`;
const exec = promisify(execFile);

export interface Harness {
  origin: string;
  internalToken: string;
  rigId: string;
  bridge: FakeBridge;
  phone: FakePhone;
  bridgeLog: string[];
  /** Runs SQL against the target's D1 and returns the first statement's rows. */
  query<T>(sql: string): Promise<T[]>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export async function startHarness(opts: { label: string; frames?: string }): Promise<Harness> {
  const stamp = Date.now();
  const rigId = `rig_${opts.label}_${stamp}`;
  /** cloud/src/db.ts firstPhoneId: a rig's first phone. */
  const phoneId = `ph_${rigId}`;
  const bridgeToken = token();
  const phoneToken = token();
  const persist = deployedOrigin ? null : mkdtempSync(join(tmpdir(), "phonepilot-e2e-"));
  const port = Number(process.env.E2E_PORT ?? 8799);
  const origin = deployedOrigin ?? `http://127.0.0.1:${port}`;
  let internalToken: string;
  if (deployedOrigin) {
    if (!process.env.INTERNAL_TOKEN) throw new Error("deployed E2E needs INTERNAL_TOKEN (env or agent/.env.e2e)");
    internalToken = process.env.INTERNAL_TOKEN;
  } else {
    internalToken = token();
  }

  const wrangler = (...args: string[]) => exec("pnpm", ["exec", "wrangler", ...args], { cwd: cloudDir, maxBuffer: 16 * 1024 * 1024 });
  // The deployed Worker's D1 is named in cloud/wrangler.deploy.json (written by `phonepilot deploy`); wrangler.jsonc is
  // the generic template.
  const where = persist ? ["--local", "--persist-to", persist] : ["--remote", "--config", "wrangler.deploy.json"];
  const d1 = (sql: string) => wrangler("d1", "execute", "DB", ...where, "--json", "--command", sql);
  const query = async <T>(sql: string): Promise<T[]> => {
    const { stdout } = await d1(sql);
    return (JSON.parse(stdout) as { results: T[] }[])[0]!.results;
  };

  let worker: ChildProcess | undefined;
  const workerLog: string[] = [];
  const cleanup = async () => {
    if (deployedOrigin) {
      // Everything this rig created. R2 frames under frames/<rigId>/ expire with the bucket's lifecycle rule.
      const runs = `(SELECT id FROM runs WHERE rig_id = ${sqlStr(rigId)})`;
      await d1(`DELETE FROM run_events WHERE run_id IN ${runs}; DELETE FROM approvals WHERE rig_id = ${sqlStr(rigId)};
        DELETE FROM runs WHERE rig_id = ${sqlStr(rigId)}; DELETE FROM schedules WHERE rig_id = ${sqlStr(rigId)};
        DELETE FROM phones WHERE id = ${sqlStr(phoneId)}; DELETE FROM rigs WHERE id = ${sqlStr(rigId)};`).catch((e) => console.error("cleanup failed", e));
    }
    if (worker?.pid) {
      try {
        process.kill(-worker.pid, "SIGTERM");
      } catch {
        // already gone
      }
    }
    if (persist) rmSync(persist, { recursive: true, force: true });
  };

  try {
    if (persist) await wrangler("d1", "migrations", "apply", "DB", "--local", "--persist-to", persist);
    // As cloud/src/db.ts insertRig: the Clicker plus its first phone, attached and active. Phone sockets authenticate
    // against phones.token_hash only (rigs.phone_token_hash is a legacy column, never read).
    await d1(`INSERT INTO rigs (id, name, platform, bridge_token_hash, phone_token_hash, created_at, active_phone_id)
      VALUES (${sqlStr(rigId)}, ${sqlStr(`e2e ${opts.label}`)}, 'ios', ${sqlStr(sha256(bridgeToken))}, ${sqlStr(sha256(phoneToken))}, ${stamp},
        ${sqlStr(phoneId)});
      INSERT INTO phones (id, name, platform, token_hash, clicker_id, attach_state, setup_json, created_at)
      VALUES (${sqlStr(phoneId)}, ${sqlStr(`e2e ${opts.label}`)}, 'ios', ${sqlStr(sha256(phoneToken))}, ${sqlStr(rigId)}, 'attached', '{}', ${stamp});`);
    if (persist) {
      worker = spawn("pnpm", ["exec", "wrangler", "dev", "--ip", "127.0.0.1", "--port", String(port), "--persist-to", persist,
        "--var", `INTERNAL_TOKEN:${internalToken}`, "--var", `HUB_BASE_URL:${origin}`, "--show-interactive-dev-session=false"],
      { cwd: cloudDir, stdio: ["ignore", "pipe", "pipe"], detached: true });
      worker.stdout!.on("data", (d) => workerLog.push(String(d)));
      worker.stderr!.on("data", (d) => workerLog.push(String(d)));
    }
    await waitForWorker(origin, rigId, internalToken, workerLog);
    const bridgeLog: string[] = [];
    const bridge = await startFakeBridge({ url: origin, rig: rigId, token: bridgeToken, mode: "abs_mouse", realtime: false,
      log: (l) => bridgeLog.push(l) });
    const phone = await startFakePhone({ url: origin, rig: rigId, token: phoneToken, platform: "ios", frames: opts.frames ?? iosFrames,
      log: () => {} });
    await waitFor(async () => {
      const s = await internalJson<{ bridge: { online: boolean }; phone: { online: boolean } }>(origin, internalToken, "GET",
        `/internal/rigs/${rigId}/status`);
      return s.bridge.online && s.phone.online;
    }, 15_000, "bridge and phone online");
    return {
      origin, internalToken, rigId, bridge, phone, bridgeLog, query,
      exec: async (sql) => void (await d1(sql)),
      close: async () => {
        await Promise.race([Promise.all([bridge.close(), phone.close()]), new Promise((r) => setTimeout(r, 3000))]);
        await cleanup();
      },
    };
  } catch (e) {
    await cleanup();
    throw e;
  }
}

export async function internalJson<T>(origin: string, internalToken: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${origin}${path}`, { method, headers: { authorization: `Bearer ${internalToken}`,
    ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
}

export async function waitFor(check: () => Promise<boolean>, timeoutMs: number, what: string, everyMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, everyMs));
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}${last ? `: ${last instanceof Error ? last.message : last}` : ""}`);
}

async function waitForWorker(origin: string, rigId: string, internalToken: string, workerLog: string[]): Promise<void> {
  try {
    await waitFor(async () => (await fetch(`${origin}/internal/rigs/${rigId}/status`, { headers: { authorization: `Bearer ${internalToken}` } }))
      .status === 200, 60_000, "the Worker", 500);
  } catch (e) {
    throw new Error(`${e instanceof Error ? e.message : e}\n${workerLog.join("")}`);
  }
}
