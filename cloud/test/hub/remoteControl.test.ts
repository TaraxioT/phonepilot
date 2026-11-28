// Unattended, part 1: live frames, the person's own commands (shared control), USER_ACTIONS_HEADER, and the refusal of
// the unlock-code commands on every generic command route.
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import {
  ApiError, DeviceAck, FrameRequest, hubErrorCode, LIVE_FRAME_HEADERS, StoredRunEvent, USER_ACTIONS_HEADER, USER_ACTIONS_MAX, UserActions,
} from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import type { DeviceHub } from "../../src/hub/DeviceHub.js";
import { apiPost, rejection } from "../phones/helpers.js";
import { api, internal } from "../routes/helpers.js";
import { openUi, sleep } from "./sockets.js";
import { waitFor } from "../phones/helpers.js";
import { USER_ACTIONS_HEADER_MAX } from "../../src/hub/unattended.js";
import { clickerCmds, JPEG, openPhoneBot, phoneStatus, unattendedRig } from "./unattendedHelpers.js";

const isFrameReq = (m: Record<string, unknown>) => m.t === "frame_req";
const tap = { op: "tap", x: 0.5, y: 0.5 } as const;

async function r2Keys(rigId: string): Promise<string[]> {
  return (await env.FRAMES.list({ prefix: `frames/${rigId}/` })).objects.map((o) => o.key);
}

describe("live frames (POST /api/phones/:phoneId/live-frame)", () => {
  it("answers image/jpeg with the frame headers; asks for no OCR, no layout, no settle; stores nothing", async () => {
    const r = await unattendedRig("ios");
    await openPhoneBot(r, "ios");
    const res = await apiPost(`/api/phones/${r.phoneId}/live-frame`, { maxSide: 512 });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get(LIVE_FRAME_HEADERS.w)).toBe("720");
    expect(res.headers.get(LIVE_FRAME_HEADERS.h)).toBe("1560");
    expect(Number(res.headers.get(LIVE_FRAME_HEADERS.ts))).toBeGreaterThan(0);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(JPEG);
    expect(await r2Keys(r.rigId)).toEqual([]);
    // No body at all uses the defaults.
    expect((await api(`/api/phones/${r.phoneId}/live-frame`, { method: "POST" })).status).toBe(200);
  });

  it("frame_req options: maxSide/quality as asked, ocr/a11y off, settleMs/quietMs 0", async () => {
    const r = await unattendedRig("ios");
    const bot = await openPhoneBot(r, "ios");
    await r.hub.liveFrame({ phoneId: r.phoneId, maxSide: 400, quality: 0.4 });
    expect(FrameRequest.parse(await bot.socket.next(isFrameReq))).toMatchObject({ maxSide: 400, quality: 0.4, ocr: false, a11y: false,
      settleMs: 0, quietMs: 0 });
  });

  it("concurrent callers share one frame request", async () => {
    const r = await unattendedRig("ios");
    const bot = await openPhoneBot(r, "ios");
    const [a, b, c] = await Promise.all([r.hub.liveFrame({}), r.hub.liveFrame({}), r.hub.liveFrame({ phoneId: r.phoneId })]);
    expect(bot.socket.all(isFrameReq)).toHaveLength(1);
    expect(a.ts).toBe(b.ts);
    expect(b.ts).toBe(c.ts);
    await r.hub.liveFrame({});
    expect(bot.socket.all(isFrameReq)).toHaveLength(2);
  });

  it("a live frame that times out fails timeout but keeps the phone socket open (the AI's frame still works)", async () => {
    const r = await unattendedRig("ios");
    const bot = await openPhoneBot(r, "ios");
    bot.silent = true;
    const e = await rejection(r.hub.liveFrame({}));
    expect(hubErrorCode(e)).toBe("timeout");
    expect((await r.hub.status()).phone.online).toBe(true);
    bot.silent = false;
    expect((await r.hub.getFrame({ settleMs: 0 })).w).toBe(720);
    const res = await (async () => { bot.silent = true; return apiPost(`/api/phones/${r.phoneId}/live-frame`); })();
    expect(res.status).toBe(504);
    expect(ApiError.parse(await res.json())).toEqual({ error: "timeout", detail: "The phone didn't send its screen in time. Try again." });
  });

  it("is not queued behind a phone-side wait", async () => {
    const r = await unattendedRig("android");
    const bot = await openPhoneBot(r, "android", { events: true, wake: false });
    const wait = r.hub.waitText({ text: "never", timeoutMs: 3000 });
    await bot.socket.next((m) => m.t === "wait_req");
    const started = Date.now();
    expect((await r.hub.liveFrame({})).w).toBe(720);
    expect(Date.now() - started).toBeLessThan(1000);
    bot.socket.ws.close();
    await rejection(wait);
  });

  it("not sharing and no phone keep today's sentences (503 phone_offline)", async () => {
    const r = await unattendedRig("ios");
    let res = await apiPost(`/api/phones/${r.phoneId}/live-frame`);
    expect(res.status).toBe(503);
    expect(ApiError.parse(await res.json())).toEqual({ error: "phone_offline", detail: "The phone isn't connected. Open Phonepilot on it." });
    const bot = await openPhoneBot(r, "ios");
    bot.silent = true;
    bot.socket.ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as { t: string; id: string };
      if (m.t === "frame_req") bot.socket.send({ t: "frame_err", id: m.id, err: "not_broadcasting" });
    });
    res = await apiPost(`/api/phones/${r.phoneId}/live-frame`);
    expect(res.status).toBe(503);
    expect(ApiError.parse(await res.json()).detail).toBe("The phone isn't sharing its screen. Open Phonepilot and tap Show screen to the AI.");
  });

  it("bad options → 400", async () => {
    const r = await unattendedRig("ios");
    expect((await apiPost(`/api/phones/${r.phoneId}/live-frame`, { maxSide: 4000 })).status).toBe(400);
  });

  it("keeps an Android phone with caps.wake awake: wake_req keepAwakeS 120, wake:false (deadline only), at most once per 45 s", async () => {
    const r = await unattendedRig("android");
    const bot = await openPhoneBot(r, "android");
    await r.hub.liveFrame({});
    await r.hub.liveFrame({});
    const wakes = bot.socket.all((m) => m.t === "wake_req");
    expect(wakes).toHaveLength(1);
    expect(wakes[0]).toMatchObject({ keepAwakeS: 120, wake: false });
  });

  it("sends no keep-awake to a phone that says it is locked or dark", async () => {
    const r = await unattendedRig("android");
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: true, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "locked");
    await r.hub.liveFrame({});
    bot.sendState({ screenOn: false, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "off");
    await r.hub.liveFrame({});
    expect(bot.socket.all((m) => m.t === "wake_req")).toEqual([]);
  });

  it("Lock releases keep-awake (keepAwakeS 0, wake:false) and none is sent until the owner acts on the phone again", async () => {
    const r = await unattendedRig("android");
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: true, locked: false, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "on");
    expect((await apiPost(`/api/phones/${r.phoneId}/lock`)).status).toBe(200);
    expect(bot.socket.all((m) => m.t === "wake_req")).toEqual([expect.objectContaining({ keepAwakeS: 0, wake: false })]);
    // Still lit (it hasn't gone dark yet): watching it sends nothing.
    await r.hub.liveFrame({});
    expect(bot.socket.all((m) => m.t === "wake_req")).toHaveLength(1);
    await r.hub.personCommand({ cmd: tap });
    expect(bot.socket.all((m) => m.t === "wake_req")).toHaveLength(2);
    expect(bot.socket.all((m) => m.t === "wake_req")[1]).toMatchObject({ keepAwakeS: 120, wake: false });
  });

  it("after Lock, the task that was running doesn't bring keep-awake back; another task does", async () => {
    const r = await unattendedRig("android");
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: true, locked: false, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "on");
    const runA = `run_a_${r.rigId}`;
    expect(await r.hub.claimRun(runA)).toBe(true);
    expect((await apiPost(`/api/phones/${r.phoneId}/lock`)).status).toBe(200);
    await r.hub.getFrame({ settleMs: 0, runId: runA });
    expect(bot.socket.all((m) => m.t === "wake_req")).toHaveLength(1);
    await r.hub.releaseRun(runA);
    await r.hub.getFrame({ settleMs: 0, runId: `run_b_${r.rigId}` });
    expect(bot.socket.all((m) => m.t === "wake_req")).toHaveLength(2);
  });
});

describe("the person's own commands", () => {
  it("are not refused while the AI is stopped (paused); the AI's still are", async () => {
    const r = await unattendedRig("android");
    await r.hub.stop();
    const res = await apiPost(`/api/phones/${r.phoneId}/command`, { cmd: tap });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(DeviceAck.parse(await res.json()).ok).toBe(true);
    expect(hubErrorCode(await rejection(r.hub.sendCommand({ cmd: tap, runId: "r1" })))).toBe("paused");
    // The legacy route is the person's too.
    expect((await apiPost(`/api/rigs/${r.rigId}/command`, { cmd: tap })).status).toBe(200);
  });

  it("have their own rate budget: the AI's 10/s doesn't starve the person, and the other way round", async () => {
    const r = await unattendedRig("android");
    await Promise.all(Array.from({ length: 10 }, () => r.hub.sendCommand({ cmd: tap })));
    expect(hubErrorCode(await rejection(r.hub.sendCommand({ cmd: tap })))).toBe("busy");
    expect((await r.hub.personCommand({ cmd: tap })).ok).toBe(true);
    await sleep(1100);
    await Promise.all(Array.from({ length: 10 }, () => r.hub.personCommand({ cmd: tap })));
    expect(hubErrorCode(await rejection(r.hub.personCommand({ cmd: tap })))).toBe("busy");
    expect((await r.hub.sendCommand({ cmd: tap })).ok).toBe(true);
  });

  it("during a task: recorded as user_action, told to the AI once through USER_ACTIONS_HEADER", async () => {
    const r = await unattendedRig("android");
    const runId = `run_ua_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    const ui = await openUi(r.rigId);
    const res = await apiPost(`/api/phones/${r.phoneId}/command`, { cmd: tap });
    expect(res.status).toBe(200);
    const ev = StoredRunEvent.parse((await ui.next<{ event: unknown }>((m) => m.t === "event")).event);
    expect(ev).toMatchObject({ runId, event: { type: "user_action", cmd: { op: "tap", x: 0.5, y: 0.5 }, ok: true } });

    // A request without the run's id, or with another run's, carries no header and leaves the list alone.
    let st = await internal(`/internal/rigs/${r.rigId}/status`);
    expect(st.headers.get(USER_ACTIONS_HEADER)).toBeNull();
    st = await internal(`/internal/rigs/${r.rigId}/status?runId=other`);
    expect(st.headers.get(USER_ACTIONS_HEADER)).toBeNull();
    // The run's next request gets it (POST body runId), then it is gone.
    const cmd = await internal(`/internal/rigs/${r.rigId}/commands`, { method: "POST", body: JSON.stringify({ cmd: { op: "key", key: "a" }, runId }) });
    expect(cmd.status).toBe(200);
    const header = cmd.headers.get(USER_ACTIONS_HEADER);
    expect(header).not.toBeNull();
    const told = UserActions.parse(JSON.parse(decodeURIComponent(header!)));
    expect(told.actions).toHaveLength(1);
    expect(told.actions[0]).toMatchObject({ cmd: { op: "tap", x: 0.5, y: 0.5 }, ok: true });
    st = await internal(`/internal/rigs/${r.rigId}/status?runId=${runId}`);
    expect(st.headers.get(USER_ACTIONS_HEADER)).toBeNull();
    // An error answer carries it too.
    await apiPost(`/api/phones/${r.phoneId}/command`, { cmd: tap });
    const err = await internal(`/internal/rigs/${r.rigId}/frame`, { method: "POST", body: JSON.stringify({ runId, settleMs: 0 }) });
    expect(err.status).toBe(503);
    expect(err.headers.get(USER_ACTIONS_HEADER)).not.toBeNull();
    ui.ws.close();
  });

  it("keeps at most USER_ACTIONS_MAX (oldest dropped) and cuts type text to 200 characters", async () => {
    const r = await unattendedRig("android");
    const runId = `run_max_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    for (let i = 0; i < USER_ACTIONS_MAX + 2; i++) {
      await r.hub.personCommand({ cmd: { op: "tap", x: i / 100, y: 0.5 } });
      if (i % 9 === 8) await sleep(1050);
    }
    await sleep(1050);
    await r.hub.personCommand({ cmd: { op: "type", text: "x".repeat(300) } });
    const got = await r.hub.takeUserActions(runId);
    expect(got!.actions).toHaveLength(USER_ACTIONS_MAX);
    expect(got!.actions[0]!.cmd).toMatchObject({ op: "tap", x: 0.03 });
    const last = got!.actions.at(-1)!.cmd;
    expect(last.op === "type" && last.text.length).toBe(200);
    expect(await r.hub.takeUserActions(runId)).toBeNull();
  });

  it("on a phone that says it is locked: taps, keys, text, swipes and long presses are sent but not recorded, pushed or told to the AI", async () => {
    const r = await unattendedRig("android");
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: true, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "locked");
    const runId = `run_pin_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    const ui = await openUi(r.rigId);
    // A swipe may be a pattern lock being drawn; a long press may be part of a PIN.
    for (const cmd of [{ op: "tap", x: 0.3, y: 0.7 }, { op: "key", key: "4", mods: [] }, { op: "type", text: "1234" },
      { op: "swipe", x1: 0.3, y1: 0.6, x2: 0.7, y2: 0.8 }, { op: "long_press", x: 0.5, y: 0.7 }]) {
      expect((await r.hub.personCommand({ cmd })).ok).toBe(true);
    }
    expect(clickerCmds(r.bridge).map((c) => c.op)).toEqual(["tap", "key", "type", "swipe", "long_press"]);
    expect(await r.hub.takeUserActions(runId)).toBeNull();
    await sleep(50);
    expect(ui.all((m) => m.t === "event")).toEqual([]);
    expect((await env.DB.prepare("SELECT json FROM run_events WHERE run_id = ?").bind(runId).all()).results).toEqual([]);
    // Once it says unlocked, the owner's actions are recorded again.
    bot.sendState({ screenOn: true, locked: false, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "on");
    await r.hub.personCommand({ cmd: tap });
    expect((await r.hub.takeUserActions(runId))!.actions).toHaveLength(1);
    ui.ws.close();
  });

  it("USER_ACTIONS_HEADER stays under 6 KB: the oldest actions are dropped, the newest kept", async () => {
    const r = await unattendedRig("android");
    const runId = `run_big_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    // Each `"` is 6 bytes once JSON-escaped and URI-encoded: 20 of these would be ~25 KB.
    for (let i = 0; i < USER_ACTIONS_MAX; i++) {
      await r.hub.personCommand({ cmd: { op: "type", text: `${String(i).padStart(2, "0")}${'"'.repeat(198)}` } });
      if (i % 9 === 8) await sleep(1050);
    }
    const res = await internal(`/internal/rigs/${r.rigId}/status?runId=${runId}`);
    expect(res.status).toBe(200);
    const header = res.headers.get(USER_ACTIONS_HEADER)!;
    expect(header.length).toBeLessThanOrEqual(USER_ACTIONS_HEADER_MAX);
    const told = UserActions.parse(JSON.parse(decodeURIComponent(header)));
    expect(told.actions.length).toBeGreaterThan(0);
    expect(told.actions.length).toBeLessThan(USER_ACTIONS_MAX);
    const last = told.actions.at(-1)!.cmd;
    expect(last.op === "type" && last.text.slice(0, 2)).toBe(String(USER_ACTIONS_MAX - 1));
  });

  it("with no task running nothing is recorded", async () => {
    const r = await unattendedRig("android");
    await r.hub.personCommand({ cmd: tap });
    await runInDurableObject(r.hub, (h: DeviceHub) => {
      const st = (h as unknown as { state(): { userActions: Record<string, unknown> } }).state();
      expect(st.userActions).toEqual({});
    });
  });
});

describe("set_secret / type_secret on generic command routes", () => {
  it("are refused with bad_request on the public, legacy and internal routes; nothing reaches the Clicker", async () => {
    const r = await unattendedRig("android", { secrets: true });
    const secret = { op: "set_secret", phoneId: r.phoneId, text: "2468" };
    const typed = { op: "type_secret", phoneId: r.phoneId };
    for (const cmd of [secret, typed]) {
      for (const res of [
        await apiPost(`/api/phones/${r.phoneId}/command`, { cmd }),
        await apiPost(`/api/rigs/${r.rigId}/command`, { cmd }),
        await internal(`/internal/rigs/${r.rigId}/commands`, { method: "POST", body: JSON.stringify({ cmd, runId: "r-secret" }) }),
      ]) {
        expect(res.status).toBe(400);
        expect(ApiError.parse(await res.json())).toMatchObject({ error: "bad_request" });
      }
    }
    await sleep(50);
    expect(clickerCmds(r.bridge).filter((c) => c.op === "set_secret" || c.op === "type_secret")).toEqual([]);
    const rows = await env.DB.prepare("SELECT json FROM run_events WHERE run_id = 'r-secret'").all();
    expect(rows.results).toEqual([]);
  });
});
