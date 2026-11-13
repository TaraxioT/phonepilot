// Simulator end-to-end (task A5). Opt-in: E2E=1 and ANTHROPIC_API_KEY, plus ANTHROPIC_WORKSPACE_ID for a key not scoped to a
// workspace (env, or agent/.env.e2e). Real API calls, costs cents.
//   pnpm --filter @esp-auto/agent test:e2e
// Starts `wrangler dev` on a throwaway local D1/R2/DO state, seeds a rig and a run, connects sim-bridge and sim-phone
// (tools/sim/frames/ios-home), then runs the real runner in-process against the Worker's /internal API.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Frame, FrameOptions, RunEvent, StartAgentRun } from "@esp-auto/contracts";
import { type FakeBridge, type FakePhone, startFakeBridge, startFakePhone } from "@esp-auto/sim";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HttpHubClient } from "../src/hubHttp.js";
import { InternalApi } from "../src/internalApi.js";
import { runAgent } from "../src/runner.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const agentDir = join(here, "..");
const cloudDir = join(agentDir, "../cloud");
const envFile = join(agentDir, ".env.e2e");
if (process.env.E2E === "1" && !process.env.ANTHROPIC_API_KEY && existsSync(envFile)) process.loadEnvFile(envFile);

const PORT = Number(process.env.E2E_PORT ?? 8799);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const exec = promisify(execFile);
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const token = () => randomBytes(24).toString("base64url");
const sqlStr = (s: string) => `'${s.replaceAll("'", "''")}'`;

const persist = mkdtempSync(join(tmpdir(), "esp-auto-e2e-"));
const internalToken = token();
const rigId = `rig_e2e_${Date.now()}`;
const runId = `run_e2e_${Date.now()}`;
const bridgeToken = token();
const phoneToken = token();
const prompt = "Open Settings";

let worker: ChildProcess | undefined;
let bridge: FakeBridge | undefined;
let phone: FakePhone | undefined;
const workerLog: string[] = [];
const bridgeLog: string[] = [];

const wrangler = (...args: string[]) => exec("pnpm", ["exec", "wrangler", ...args], { cwd: cloudDir, maxBuffer: 16 * 1024 * 1024 });
const d1 = (sql: string) => wrangler("d1", "execute", "DB", "--local", "--persist-to", persist, "--json", "--command", sql);

async function waitForWorker(): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${ORIGIN}/internal/rigs/${rigId}/status`, { headers: { authorization: `Bearer ${internalToken}` } });
      if (res.status === 200) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`wrangler dev did not come up:\n${workerLog.join("")}`);
}

describe.skipIf(process.env.E2E !== "1")("agent end-to-end against simulators", () => {
  beforeAll(async () => {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error("E2E needs ANTHROPIC_API_KEY (env or agent/.env.e2e)");
    await wrangler("d1", "migrations", "apply", "DB", "--local", "--persist-to", persist);
    const now = Date.now();
    await d1(`INSERT INTO rigs (id, name, platform, bridge_token_hash, phone_token_hash, created_at)
      VALUES (${sqlStr(rigId)}, 'e2e', 'ios', ${sqlStr(sha256(bridgeToken))}, ${sqlStr(sha256(phoneToken))}, ${now});
      INSERT INTO runs (id, rig_id, kind, status, prompt, started_at) VALUES (${sqlStr(runId)}, ${sqlStr(rigId)}, 'agent', 'queued', ${sqlStr(prompt)}, ${now});`);
    worker = spawn("pnpm", ["exec", "wrangler", "dev", "--ip", "127.0.0.1", "--port", String(PORT), "--persist-to", persist,
      "--var", `INTERNAL_TOKEN:${internalToken}`, "--var", `HUB_BASE_URL:${ORIGIN}`, "--show-interactive-dev-session=false"],
    { cwd: cloudDir, stdio: ["ignore", "pipe", "pipe"], detached: true });
    worker.stdout!.on("data", (d) => workerLog.push(String(d)));
    worker.stderr!.on("data", (d) => workerLog.push(String(d)));
    await waitForWorker();
    bridge = await startFakeBridge({ url: ORIGIN, rig: rigId, token: bridgeToken, mode: "abs_mouse", realtime: false, log: (l) => bridgeLog.push(l) });
    phone = await startFakePhone({ url: ORIGIN, rig: rigId, token: phoneToken, platform: "ios",
      frames: join(agentDir, "../tools/sim/frames/ios-home"), log: () => {} });
    await new Promise((r) => setTimeout(r, 500)); // hellos land
  }, 120_000);

  afterAll(async () => {
    await Promise.race([Promise.all([bridge?.close(), phone?.close()]), new Promise((r) => setTimeout(r, 3000))]);
    if (worker?.pid) {
      try {
        process.kill(-worker.pid, "SIGTERM");
      } catch {
        // already gone
      }
    }
    rmSync(persist, { recursive: true, force: true });
  }, 30_000);

  it("'Open Settings' looks at the screen, taps through the bridge and succeeds", async () => {
    const api = new InternalApi(ORIGIN, internalToken);
    const http = new HttpHubClient(api, rigId, runId);
    const frameCalls: Partial<FrameOptions>[] = [];
    const hub = {
      sendCommand: http.sendCommand.bind(http),
      setClipboard: http.setClipboard.bind(http),
      getFrame: async (opts: Partial<FrameOptions> & { runId?: string }): Promise<Frame> => (frameCalls.push(opts), http.getFrame(opts)),
    };
    const status = await http.status();
    expect(status.bridge.online && status.phone.online).toBe(true);

    const events: RunEvent[] = [];
    const input: StartAgentRun = { runId, rigId, kind: "agent", prompt, platform: "ios" };
    process.env.AGENT_WORKSPACE ??= join(agentDir, "workspace");
    const out = await runAgent(input, {
      hub, api, status, signal: new AbortController().signal,
      events: async (ev) => {
        events.push(ev);
        await api.postEvent(runId, ev);
      },
    });
    console.log(JSON.stringify({ out, frames: frameCalls.length, commands: bridge!.executed.map((e) => e.cmd), agentText: events.filter((e) => e.type === "agent_text") }, null, 1));

    // It looked before acting: a `screen` call (maxSide 1024) or an action's after-screenshot (768). Pointer tools refuse
    // to run without one, and the model sometimes starts with open_app instead of screen.
    expect(frameCalls.length).toBeGreaterThan(0);
    const ops = bridge!.executed.map((e) => e.cmd.op);
    expect(ops.some((op) => op === "tap" || op === "key")).toBe(true); // tap_text or open_app reached the bridge
    expect(bridgeLog.length).toBeGreaterThan(0);
    expect(out.outcome).toBe("succeeded");
    expect(events.at(-1)).toMatchObject({ type: "done", outcome: "succeeded" });

    const { stdout } = await d1(`SELECT status, summary FROM runs WHERE id = ${sqlStr(runId)}`);
    const rows = (JSON.parse(stdout) as { results: { status: string }[] }[])[0]!.results;
    expect(rows[0]!.status).toBe("succeeded");
  }, 300_000);
});
