// GET /app/activity: what the AI is doing on the calling phone (mirrored on the phone's home screen).
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { AppActivity } from "@phonepilot/contracts";
import { insertRun, insertRunEvent } from "../../src/db.js";
import { ACTIVITY_LINGER_MS, phoneActivity } from "../../src/routes/app.js";
import { addPhone, app } from "./helpers.js";

const run = (id: string, phoneId: string, startedAt: number, endedAt: number | null, status: "running" | "succeeded") => ({
  id, rigId: "rig_x", kind: "agent" as const, status, prompt: "Send the photo to Mum", recipeId: null, recipeVersion: null,
  summary: null, startedAt, endedAt, phoneId, phoneName: "iQOO",
});

describe("GET /app/activity", () => {
  it("is null for a phone with no tasks, and needs the phone token", async () => {
    const p = await addPhone("iQOO");
    const res = await app("/app/activity", p.phoneToken);
    expect(res.status).toBe(200);
    expect(AppActivity.parse(await res.json())).toEqual({ run: null });
    expect((await app("/app/activity", null)).status).toBe(401);
  });

  it("counts steps and shows the AI's latest words, else the latest action", async () => {
    const p = await addPhone("iQOO");
    const now = Date.now();
    await insertRun(env.DB, run("run_act1", p.phoneId, now - 5000, null, "running"));
    let seq = 0;
    const ev = (event: object) => insertRunEvent(env.DB, { runId: "run_act1", seq: seq++, ts: now, event } as never);
    await ev({ type: "status", status: "running" });
    await ev({ type: "action", action: { op: "open_app", name: "WhatsApp" }, ok: true });
    expect((await phoneActivity(env, p.phoneId)).run).toMatchObject({ id: "run_act1", status: "running", step: 1, last: "Opened WhatsApp" });
    await ev({ type: "agent_text", text: "Looking for   Mum's chat" });
    await ev({ type: "action", action: { op: "tap_text", text: "Mum", occurrence: 1, approve: false }, ok: true });
    const body = AppActivity.parse(await (await app("/app/activity", p.phoneToken)).json());
    expect(body.run).toMatchObject({ step: 2, last: "Looking for Mum's chat", endedAt: null });
  });

  it("keeps a finished task for 10 minutes, then shows nothing", async () => {
    const p = await addPhone("Pixel");
    const now = Date.now();
    await insertRun(env.DB, run("run_act2", p.phoneId, now - 60_000, now - 1000, "succeeded"));
    await insertRunEvent(env.DB, { runId: "run_act2", seq: 0, ts: now, event: { type: "done", outcome: "succeeded", summary: "Sent." } });
    expect((await phoneActivity(env, p.phoneId, now)).run).toMatchObject({ status: "succeeded", last: "Sent." });
    expect((await phoneActivity(env, p.phoneId, now + ACTIVITY_LINGER_MS + 1000)).run).toBeNull();
  });
});
