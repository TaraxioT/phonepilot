// GET /app/activity over runs with many events: D1 returns the step count and the latest rows, and the response is
// exactly what loading and parsing every event gave.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { insertRun } from "../../src/db.js";
import { phoneActivity } from "../../src/routes/app.js";
import { addPhone, app } from "./helpers.js";

const run = (id: string, phoneId: string, startedAt: number) => ({
  id, rigId: "rig_x", kind: "agent" as const, status: "running" as const, prompt: "Send the photo to Mum", recipeId: null,
  recipeVersion: null, summary: null, startedAt, endedAt: null, phoneId, phoneName: "iQOO",
});

/** Appends events to a run in D1 batches; returns a function that appends more. */
function events(runId: string) {
  let seq = 0;
  return async (list: object[]) => {
    const stmts = list.map((event) => env.DB.prepare("INSERT INTO run_events (run_id, seq, ts, json) VALUES (?, ?, ?, ?)")
      .bind(runId, seq++, Date.now(), JSON.stringify(event)));
    for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  };
}

describe("GET /app/activity with many events", () => {
  it("counts steps and finds the latest words past blank ones, with the same response bytes", async () => {
    const p = await addPhone("iQOO");
    const startedAt = Date.now() - 60_000;
    await insertRun(env.DB, run("run_many1", p.phoneId, startedAt));
    const add = events("run_many1");
    const bulk: object[] = [{ type: "status", status: "running" }];
    for (let i = 0; i < 900; i++) {
      if (i % 4 === 0) bulk.push({ type: "action", action: { op: "tap_text", text: `Item ${i}`, occurrence: 1, approve: false }, ok: true });
      else if (i % 4 === 1) bulk.push({ type: "recipe_step", index: i, ok: true });
      else if (i % 4 === 2) bulk.push({ type: "agent_text", text: `Thinking ${i}` });
      else bulk.push({ type: "frame", frameKey: `k${i}`, w: 10, h: 20 });
    }
    await add(bulk);
    // Blank words never replace earlier ones: ASCII blanks and more Unicode-only blanks than one page of rows.
    const blanks: object[] = [{ type: "agent_text", text: "   " }, { type: "agent_text", text: "\n\t" }];
    for (let i = 0; i < 20; i++) blanks.push({ type: "agent_text", text: "  " });
    await add([...blanks, { type: "action", action: { op: "open_app", name: "WhatsApp" }, ok: true }]);

    const res = await app("/app/activity", p.phoneToken);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(JSON.stringify({ run: { id: "run_many1", prompt: "Send the photo to Mum", status: "running", step: 451,
      last: "Thinking 898", startedAt, endedAt: null } }));

    await add([{ type: "done", outcome: "succeeded", summary: "  Sent   the\nphoto.  " }]);
    expect((await phoneActivity(env, p.phoneId)).run).toMatchObject({ step: 451, last: "Sent the photo." });
  });

  it("with no words, shows the latest action", async () => {
    const p = await addPhone("Pixel");
    await insertRun(env.DB, run("run_many2", p.phoneId, Date.now() - 1000));
    const add = events("run_many2");
    const bulk: object[] = [];
    for (let i = 0; i < 300; i++) bulk.push({ type: "action", action: { op: "tap_text", text: `Item ${i}`, occurrence: 1, approve: false }, ok: true });
    bulk.push({ type: "agent_text", text: " " });
    await add(bulk);
    expect((await phoneActivity(env, p.phoneId)).run).toMatchObject({ step: 300, last: 'Tapped "Item 299"' });
  });
});
