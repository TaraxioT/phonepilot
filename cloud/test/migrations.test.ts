// Migration 0004 (phones first) on top of 0001–0003 with data written by the previous Worker, in a D1 of its own
// (MIGRATION_DB, vitest.config.ts), so the real schema the other tests use is never touched.
import { env } from "cloudflare:workers";
import type { D1Migration } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { newToken, sha256Hex } from "../src/auth.js";
import { getClicker, getPhoneByTokenHash, getRun, hubIdOf, listClickerPhones, listRuns } from "../src/db.js";
import { getRecipeSummary, getSchedule } from "../src/recipes/store.js";

const migrations = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;
const db = (env as unknown as { MIGRATION_DB: D1Database }).MIGRATION_DB;
const byPrefix = (p: string) => migrations.find((m) => m.name.startsWith(p))!;
const isBackfill = (q: string) => /^\s*(--[^\n]*\n\s*)*(INSERT|UPDATE)/i.test(q);

async function apply(m: D1Migration): Promise<void> {
  for (const q of m.queries) await db.prepare(q).run();
}

describe("migration 0004_phones_first", () => {
  it("applies on top of 0001–0003 with old data; every old row still reads, phones and phone columns are backfilled", async () => {
    for (const p of ["0001", "0002", "0003"]) await apply(byPrefix(p));

    // Data as the previous Worker wrote it: a board with two phones (the iPhone active), a stray rig with no phone, runs,
    // a recipe with a schedule on the board.
    const iphoneToken = newToken();
    const iqooToken = newToken();
    const t0 = 1_700_000_000_000;
    await db.batch([
      db.prepare(`INSERT INTO rigs (id, name, platform, bridge_token_hash, phone_token_hash, created_at, active_phone_id)
        VALUES ('rig1', 'board', 'ios', 'bh1', ?, ?, 'ph_rig1')`).bind(await sha256Hex(iphoneToken), t0),
      db.prepare(`INSERT INTO rig_phones (id, rig_id, name, platform, token_hash, created_at) VALUES ('ph_rig1', 'rig1', 'iPhone', 'ios', ?, ?)`)
        .bind(await sha256Hex(iphoneToken), t0),
      db.prepare(`INSERT INTO rig_phones (id, rig_id, name, platform, token_hash, created_at) VALUES ('ph_two', 'rig1', 'iQOO', 'android', ?, ?)`)
        .bind(await sha256Hex(iqooToken), t0 + 1),
      db.prepare(`INSERT INTO rigs (id, name, platform, bridge_token_hash, phone_token_hash, created_at, active_phone_id)
        VALUES ('rig2', 'stray', 'android', 'bh2', 'ph2', ?, NULL)`).bind(t0 + 2),
      db.prepare(`INSERT INTO runs (id, rig_id, kind, status, prompt, recipe_id, recipe_version, summary, started_at, ended_at)
        VALUES ('run1', 'rig1', 'agent', 'succeeded', 'Text Mum', NULL, NULL, 'done', ?, ?)`).bind(t0 + 10, t0 + 20),
      db.prepare(`INSERT INTO runs (id, rig_id, kind, status, prompt, recipe_id, recipe_version, summary, started_at, ended_at)
        VALUES ('run2', 'rig2', 'agent', 'failed', 'x', NULL, NULL, NULL, ?, ?)`).bind(t0 + 30, t0 + 40),
      db.prepare(`INSERT INTO recipes (id, name, platform, active_version, webhook_token_hash, created_at) VALUES ('rc1', 'Home', 'ios', 1, NULL, ?)`)
        .bind(t0),
      db.prepare(`INSERT INTO recipe_versions (recipe_id, version, body_json, status, created_by, created_at)
        VALUES ('rc1', 1, ?, 'active', 'user', ?)`).bind(JSON.stringify({ name: "Home", platform: "ios", params: {}, steps: [{ op: "system", action: "home" }] }), t0),
      db.prepare(`INSERT INTO schedules (recipe_id, rig_id, cron, params_json, next_run_at) VALUES ('rc1', 'rig1', '0 7 * * *', '{}', ?)`).bind(t0 + 99),
    ]);

    await apply(byPrefix("0004"));
    // The current code reads the columns 0005 (unattended) and 0006 (hands) add, so apply them too before reading back.
    await apply(byPrefix("0005"));
    await apply(byPrefix("0006"));

    // Phones: same ids, names, platforms and token hashes, attached to their board.
    const phones = await listClickerPhones(db, "rig1");
    expect(phones.map((p) => ({ id: p.id, name: p.name, platform: p.platform, clickerId: p.clickerId, attachState: p.attachState, setup: p.setup })))
      .toEqual([
        { id: "ph_rig1", name: "iPhone", platform: "ios", clickerId: "rig1", attachState: "attached", setup: {} },
        { id: "ph_two", name: "iQOO", platform: "android", clickerId: "rig1", attachState: "attached", setup: {} },
      ]);
    // 0005: no unlock-code bit and no learned share point yet.
    expect(phones.map((p) => [p.unlockEnter, p.sharePoint])).toEqual([[null, null], [null, null]]);
    // 0006: hands_auto NULL reads as the default (off, since 2026-12-03).
    expect(phones.map((p) => p.handsAuto)).toEqual([false, false]);
    // A paired phone keeps working: its token finds it through the new index, and its hub is still its board.
    const iqoo = await getPhoneByTokenHash(db, await sha256Hex(iqooToken));
    expect(iqoo?.id).toBe("ph_two");
    expect(hubIdOf(iqoo!)).toBe("rig1");
    expect(await getPhoneByTokenHash(db, await sha256Hex(newToken()))).toBeNull();

    // Runs: the board's active phone, with its name; a rig with no active phone stays NULL. Old rows still read.
    expect(await getRun(db, "run1")).toMatchObject({ id: "run1", rigId: "rig1", status: "succeeded", phoneId: "ph_rig1", phoneName: "iPhone" });
    expect(await getRun(db, "run2")).toMatchObject({ id: "run2", rigId: "rig2", phoneId: null, phoneName: null });
    expect((await listRuns(db, { phoneId: "ph_rig1" })).map((r) => r.id)).toEqual(["run1"]);
    expect((await listRuns(db, { rigId: "rig2" })).map((r) => r.id)).toEqual(["run2"]);

    // Schedules run on the board's active phone; the recipe has no default phone yet.
    expect(await getSchedule(db, "rc1")).toMatchObject({ cron: "0 7 * * *", rigId: "rig1", phoneId: "ph_rig1", needsPhone: false });
    expect(await getRecipeSummary(db, "rc1")).toMatchObject({ id: "rc1", phoneId: null, schedule: { phoneId: "ph_rig1", needsPhone: false } });

    // Clickers: the new columns start empty.
    expect(await getClicker(db, "rig1")).toEqual({ id: "rig1", createdAt: t0, activePhoneId: "ph_rig1", clickerName: null, fw: null, hw: null });
    expect((await getClicker(db, "rig2"))!.activePhoneId).toBeNull();

    // The old tables are untouched (the previous Worker still runs on them after a rollback).
    const legacy = await db.prepare("SELECT COUNT(*) AS c FROM rig_phones").first<{ c: number }>();
    expect(legacy!.c).toBe(2);

    // The backfills are idempotent.
    for (const q of byPrefix("0004").queries.filter(isBackfill)) await db.prepare(q).run();
    expect((await db.prepare("SELECT COUNT(*) AS c FROM phones").first<{ c: number }>())!.c).toBe(2);
    expect((await getRun(db, "run1"))!.phoneId).toBe("ph_rig1");

    // A deleted phone pauses its schedule ("needs a phone"); runs keep the name snapshot.
    await db.prepare("DELETE FROM phones WHERE id = 'ph_rig1'").run();
    expect(await getSchedule(db, "rc1")).toMatchObject({ phoneId: null, needsPhone: true });
    expect(await getRun(db, "run1")).toMatchObject({ phoneId: "ph_rig1", phoneName: "iPhone" });
  });

  it("is additive: no statement drops or rewrites a table", () => {
    for (const q of byPrefix("0004").queries) expect(q).not.toMatch(/\b(DROP|RENAME|DELETE)\b/i);
  });
});
