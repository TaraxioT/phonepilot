import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { StartAgentRun } from "@esp-auto/contracts";
import startFixture from "@esp-auto/contracts/fixtures/StartAgentRun.agent.json" with { type: "json" };
import { afterEach, describe, expect, it } from "vitest";
import { createAgentServer } from "../src/server.js";

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

interface Started { input: StartAgentRun; signal: AbortSignal; finish: () => void }

async function boot() {
  const started: Started[] = [];
  server = createAgentServer({
    startRun: (input, signal) => new Promise<void>((resolve) => started.push({ input, signal, finish: resolve })),
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, started };
}

const post = (url: string, body?: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

describe("agent server", () => {
  it("GET /healthz → 200", async () => {
    const { base } = await boot();
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, activeRuns: 0, runIds: [] });
  });

  it("POST /runs validates StartAgentRun (400 on bad body)", async () => {
    const { base, started } = await boot();
    const res = await post(`${base}/runs`, { ...startFixture, prompt: "" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "bad_request" });
    const notJson = await fetch(`${base}/runs`, { method: "POST", body: "{nope" });
    expect(notJson.status).toBe(400);
    expect(started).toHaveLength(0);
  });

  it("POST /runs → 202 and runs in the background", async () => {
    const { base, started } = await boot();
    const res = await post(`${base}/runs`, startFixture);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ runId: startFixture.runId });
    expect(started).toHaveLength(1);
    expect(started[0]!.input).toEqual(startFixture);
    expect(((await (await fetch(`${base}/healthz`)).json()) as { activeRuns: number }).activeRuns).toBe(1);
    started[0]!.finish();
    await new Promise((r) => setTimeout(r, 10));
    expect(((await (await fetch(`${base}/healthz`)).json()) as { activeRuns: number }).activeRuns).toBe(0);
  });

  it("a second run while one is active → 409 busy; the same runId again is accepted without restarting", async () => {
    const { base, started } = await boot();
    await post(`${base}/runs`, startFixture);
    const again = await post(`${base}/runs`, startFixture);
    expect(again.status).toBe(202);
    const other = await post(`${base}/runs`, { ...startFixture, runId: "run_02" });
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ error: "busy" });
    expect(started).toHaveLength(1);
  });

  it("POST /runs/:runId/cancel → 204 and aborts the run's signal; unknown run → 204", async () => {
    const { base, started } = await boot();
    await post(`${base}/runs`, startFixture);
    const res = await post(`${base}/runs/${startFixture.runId}/cancel`);
    expect(res.status).toBe(204);
    expect(started[0]!.signal.aborted).toBe(true);
    expect((await post(`${base}/runs/nope/cancel`)).status).toBe(204);
  });

  it("unknown route → 404", async () => {
    const { base } = await boot();
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });

  it("healthz lists the active run ids, and stopAll aborts them with the given reason", async () => {
    const { base, started } = await boot();
    await fetch(`${base}/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(startFixture) });
    expect(((await (await fetch(`${base}/healthz`)).json()) as { runIds: string[] }).runIds).toEqual([startFixture.runId]);
    started[0]!.signal.addEventListener("abort", () => started[0]!.finish());
    const reason = new Error("shutdown");
    await (server as unknown as { stopAll(r: unknown, ms: number): Promise<void> }).stopAll(reason, 1000);
    expect(started[0]!.signal.reason).toBe(reason);
    expect(((await (await fetch(`${base}/healthz`)).json()) as { runIds: string[] }).runIds).toEqual([]);
  });
});
