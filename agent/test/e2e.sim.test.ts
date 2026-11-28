// Simulator end-to-end (task A5; X3 step 1 with E2E_ORIGIN). Opt-in: E2E=1 and the secrets in e2eHarness.ts. Real API
// calls, costs cents.
//   pnpm --filter @phonepilot/agent test:e2e                                          (wrangler dev)
//   E2E_ORIGIN=https://esp-auto.mathew.workers.dev pnpm --filter @phonepilot/agent test:e2e   (deployed Worker)
// Seeds a throwaway rig and a run, connects sim-bridge and sim-phone (tools/sim/frames/ios-home), then runs the real runner
// in-process against the Worker's /internal API.
import type { Frame, FrameOptions, RunEvent, StartAgentRun } from "@phonepilot/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HttpHubClient } from "../src/hubHttp.js";
import { InternalApi } from "../src/internalApi.js";
import { runAgent } from "../src/runner.js";
import { agentDir, enabled, type Harness, sqlStr, startHarness } from "./e2eHarness.js";

const prompt = "Open Settings";
let h: Harness | undefined;
let runId = "";

describe.skipIf(!enabled)("agent end-to-end against simulators", () => {
  beforeAll(async () => {
    h = await startHarness({ label: "a5" });
    runId = `run_e2e_${Date.now()}`;
    await h.exec(`INSERT INTO runs (id, rig_id, kind, status, prompt, started_at)
      VALUES (${sqlStr(runId)}, ${sqlStr(h.rigId)}, 'agent', 'queued', ${sqlStr(prompt)}, ${Date.now()});`);
  }, 120_000);

  afterAll(async () => {
    await h?.close();
  }, 60_000);

  it("'Open Settings' looks at the screen, taps through the bridge and succeeds", async () => {
    const api = new InternalApi(h!.origin, h!.internalToken);
    const http = new HttpHubClient(api, h!.rigId, runId);
    const frameCalls: Partial<FrameOptions>[] = [];
    const hub = {
      sendCommand: http.sendCommand.bind(http),
      setClipboard: http.setClipboard.bind(http),
      getFrame: async (opts: Partial<FrameOptions> & { runId?: string }): Promise<Frame> => (frameCalls.push(opts), http.getFrame(opts)),
    };
    const status = await http.status();
    expect(status.bridge.online && status.phone.online).toBe(true);

    const events: RunEvent[] = [];
    const input: StartAgentRun = { runId, rigId: h!.rigId, kind: "agent", prompt, platform: "ios" };
    process.env.AGENT_WORKSPACE ??= `${agentDir}/workspace`;
    const out = await runAgent(input, {
      hub, api, status, signal: new AbortController().signal,
      events: async (ev) => {
        events.push(ev);
        await api.postEvent(runId, ev);
      },
    });
    console.log(JSON.stringify({ origin: h!.origin, out, frames: frameCalls.length, commands: h!.bridge.executed.map((e) => e.cmd),
      agentText: events.filter((e) => e.type === "agent_text") }, null, 1));

    // It looked before acting: a `screen` call or an action's after-screenshot (both maxSide 1024, the view). Pointer
    // tools refuse to run without one, and the model sometimes starts with open_app instead of screen.
    expect(frameCalls.length).toBeGreaterThan(0);
    const ops = h!.bridge.executed.map((e) => e.cmd.op);
    expect(ops.some((op) => op === "tap" || op === "key")).toBe(true); // tap_text or open_app reached the bridge
    expect(h!.bridgeLog.length).toBeGreaterThan(0);
    expect(out.outcome).toBe("succeeded");
    expect(events.at(-1)).toMatchObject({ type: "done", outcome: "succeeded" });
    // Every action the AI took reached the run's timeline as an `action` event, before done.
    const actions = events.filter((e) => e.type === "action");
    expect(actions.length).toBeGreaterThan(0);
    expect(events.findIndex((e) => e.type === "action")).toBeLessThan(events.length - 1);

    const rows = await h!.query<{ status: string }>(`SELECT status, summary FROM runs WHERE id = ${sqlStr(runId)}`);
    expect(rows[0]!.status).toBe("succeeded");
  }, 300_000);
});
