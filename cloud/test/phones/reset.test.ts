// The phone reset (cloud/scripts/clear-phones.sql, run as-is): phones go, Clickers stay online "not attached", tasks,
// routines and schedules stay (schedules pause), and live hubs drop the sockets of the deleted phones.
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { ClickerListResponse, CmdEnvelope, RecipeSummary, SaveRecipeResponse } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../../src/auth.js";
import { getRun, insertRun, newRunId } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import type { DeviceHub } from "../../src/hub/DeviceHub.js";
import { autoAck, openBridge, openSocket } from "../hub/sockets.js";
import { api } from "../routes/helpers.js";
import { addClicker, apiPost, isCmd, linkedPhone, waitFor } from "./helpers.js";

const sql = (env as unknown as { CLEAR_PHONES_SQL: string }).CLEAR_PHONES_SQL;
/** The script's statements, comments removed. */
const statements = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").split(";").map((q) => q.trim()).filter(Boolean);
const count = async (q: string) => (await env.DB.prepare(q).first<{ c: number }>())!.c;

describe("clear-phones.sql", () => {
  it("touches only phones, rig_phones, rigs.active_phone_id and schedules.phone_id", () => {
    expect(statements).toEqual([
      "DELETE FROM phones",
      "DELETE FROM rig_phones",
      "UPDATE rigs SET active_phone_id = NULL",
      "UPDATE schedules SET phone_id = NULL",
    ]);
  });

  it("clears the phones; Clickers keep their credentials and stay online; runs and routines stay; schedules pause", async () => {
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "android", "iQOO");
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { mode: "touch" });
    autoAck(bridge);
    const recipe = SaveRecipeResponse.parse(await (await apiPost("/api/recipes",
      { name: "Home", platform: "android", params: {}, steps: [{ op: "system", action: "home" }] })).json()).recipeId;
    expect((await api(`/api/recipes/${recipe}/schedule`, { method: "PUT", body: JSON.stringify({ cron: "0 7 * * *", phoneId: a.phoneId }) })).status).toBe(200);
    const runId = newRunId();
    await insertRun(env.DB, { id: runId, rigId: c.clickerId, kind: "agent", status: "succeeded", prompt: "Text Mum", recipeId: null,
      recipeVersion: null, summary: "Sent", startedAt: Date.now(), endedAt: Date.now(), phoneId: a.phoneId, phoneName: "iQOO" });
    const rigBefore = await env.DB.prepare("SELECT * FROM rigs WHERE id = ?").bind(c.clickerId).first<Record<string, unknown>>();

    for (const q of statements) await env.DB.prepare(q).run();

    expect(await count("SELECT COUNT(*) AS c FROM phones")).toBe(0);
    expect(await count("SELECT COUNT(*) AS c FROM rig_phones")).toBe(0);
    const rigAfter = await env.DB.prepare("SELECT * FROM rigs WHERE id = ?").bind(c.clickerId).first<Record<string, unknown>>();
    expect(rigAfter).toEqual({ ...rigBefore, active_phone_id: null });
    expect(rigAfter!.bridge_token_hash).toBe(await sha256Hex(c.bridgeToken));
    expect(await getRun(env.DB, runId)).toMatchObject({ prompt: "Text Mum", phoneId: a.phoneId, phoneName: "iQOO" });
    const summary = RecipeSummary.parse(((await (await api(`/api/recipes/${recipe}`)).json()) as { recipe: unknown }).recipe);
    expect(summary.schedule).toMatchObject({ cron: "0 7 * * *", phoneId: null, needsPhone: true });

    // The hub notices within its roster TTL: the deleted phone's socket is closed, and its token is refused.
    const hub = hubFor(env, c.clickerId);
    await runInDurableObject(hub, (h: DeviceHub) => { h.rosterTtlMs = 0; });
    const st = await hub.status();
    expect(st.phones).toEqual([]);
    expect(st.bridge.online).toBe(true);
    expect(await a.socket.closed).toMatchObject({ code: 4005 });
    await expect(openSocket("/ws/phone", { Authorization: `Bearer ${a.phoneToken}` })).rejects.toThrow(/401/);

    // The Clicker is "not attached" and still online; its bridge token still works.
    const list = ClickerListResponse.parse(await (await api("/api/clickers")).json());
    expect(list.clickers.find((x) => x.id === c.clickerId)).toMatchObject({ online: true, activePhoneId: null, phoneIds: [] });
    bridge.ws.close();
    await waitFor(async () => !(await hub.status()).bridge.online);
    (await openBridge(c.clickerId, c.bridgeToken)).ws.close();
  });

  it("a 0.3.0 Clicker still filtering for a cleared phone is told to drop the filter and forget it (live bug 2026-11-14)", async () => {
    // Found live: after the reset the Clicker kept accepting only the deleted iPhone's bond, so the iQOO's pairing was
    // dropped at once. The server must send select_phone(null, keep: []) when no phone is served any more.
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "ios", "iPhone");
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { fw: "0.3.0", mode: "abs_mouse", activePhone: a.phoneId, phones: [a.phoneId] });
    autoAck(bridge);
    const hub = hubFor(env, c.clickerId);
    await waitFor(async () => (await hub.status()).bridge.online);
    expect(bridge.all(isCmd("select_phone"))).toHaveLength(0); // it already serves the served phone

    for (const q of statements) await env.DB.prepare(q).run();
    await runInDurableObject(hub, (h: DeviceHub) => { h.rosterTtlMs = 0; });
    await hub.status();
    const sent = CmdEnvelope.parse(await bridge.next(isCmd("select_phone"))).cmd;
    expect(sent).toEqual({ op: "select_phone", phoneId: null, keep: [] });

    // Acked: nothing more is sent on later reloads.
    await waitFor(async () => (await hub.status()).bridge.online);
    await hub.status();
    expect(bridge.all(isCmd("select_phone"))).toHaveLength(1);
    bridge.ws.close();
  });
});
