// Unattended, part 2: what the hub knows about a phone's screen, the unlock code (passcode route, attempt limit,
// unlock), lock, the bring-up on every path, /app/share-prompt and learn-share.
import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { ApiError, type BringUp, type DeviceAck, hubErrorCode, PhoneSummary, type RigStatus, UNLOCK_MAX_ATTEMPTS } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import type { DeviceHub } from "../../src/hub/DeviceHub.js";
import { api, BASE, internal } from "../routes/helpers.js";
import { apiPost, appPost, rejection, summary, waitFor } from "../phones/helpers.js";
import { openPhone, openUi, sleep } from "./sockets.js";
import { clickerCmds, openPhoneBot, phoneBot, phoneStatus, type Rig, unattendedRig } from "./unattendedHelpers.js";

const put = (path: string, data: unknown) => api(path, { method: "PUT", body: JSON.stringify(data) });
async function expectError(res: Response, status: number, code: string, detail?: string | RegExp): Promise<void> {
  expect(res.status, await res.clone().text()).toBe(status);
  const body = ApiError.parse(await res.json());
  expect(body.error).toBe(code);
  if (typeof detail === "string") expect(body.detail).toBe(detail);
  else if (detail) expect(body.detail).toMatch(detail);
}
const ops = (r: Rig) => clickerCmds(r.bridge).map((c) => (c.op === "key" ? `key:${String(c.key)}${(c.mods as string[]).length ? `+${(c.mods as string[]).join("+")}` : ""}`
  : c.op === "consumer" ? `consumer:${String(c.usage)}` : String(c.op)));
async function phoneName(r: Rig): Promise<string> {
  return (await phoneStatus(r)).name;
}
/** Records every RigStatus.bringUp step pushed to a UI socket. */
async function stepRecorder(r: Rig): Promise<{ steps: string[]; cleared: () => boolean }> {
  const ui = await openUi(r.rigId);
  const steps: string[] = [];
  let sawNullAfter = false;
  ui.ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data)) as { t: string; status?: RigStatus };
    if (m.t !== "status") return;
    const b = m.status?.bringUp as BringUp | null | undefined;
    if (b) { if (steps.at(-1) !== b.step) steps.push(b.step); sawNullAfter = false; } else if (steps.length) sawNullAfter = true;
  });
  return { steps, cleared: () => sawNullAfter };
}

describe("what the hub knows about a phone's screen", () => {
  it("PhoneState → RigStatus.phones[].screen and PhoneSummary.screen; unknown once the phone goes", async () => {
    const r = await unattendedRig("android");
    expect((await phoneStatus(r)).screen).toBeUndefined();
    expect((await summary(r.phoneId)).screen).toBe("unknown");
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: true, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "locked");
    expect((await summary(r.phoneId)).screen).toBe("locked");
    bot.sendState({ screenOn: false, locked: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "off");
    bot.sendState({ screenOn: true, locked: false });
    await waitFor(async () => (await summary(r.phoneId)).screen === "on");
    bot.socket.ws.close();
    await waitFor(async () => (await summary(r.phoneId)).screen === "unknown");
  });

  it("passcode from the Clicker's hello; unlock.supported from its firmware; autoShare by platform and learned point", async () => {
    const a = await unattendedRig("android", { secrets: true });
    expect(await phoneStatus(a)).toMatchObject({ passcode: true, shareLearned: false });
    expect(await summary(a.phoneId)).toMatchObject({ unlock: { supported: true, saved: true }, autoShare: "not_needed", bringUp: null });
    const old = await unattendedRig("android", { fw: "0.3.4" });
    expect(await summary(old.phoneId)).toMatchObject({ unlock: { supported: false, saved: false } });
    const ios = await unattendedRig("ios");
    expect((await summary(ios.phoneId)).autoShare).toBe("needs_learning");
    const res = await apiPost(`/api/phones/${ios.phoneId}/learn-share`, { x: 0.5, y: 0.86 });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(PhoneSummary.parse(await res.json()).autoShare).toBe("ready");
    expect(await phoneStatus(ios)).toMatchObject({ shareLearned: true });
    const row = await env.DB.prepare("SELECT share_x, share_y FROM phones WHERE id = ?").bind(ios.phoneId).first();
    expect(row).toEqual({ share_x: 0.5, share_y: 0.86 });
  });

  it("the website's phone buttons have /internal/phones/:phoneId/* twins (Bearer INTERNAL_TOKEN)", async () => {
    const ios = await unattendedRig("ios");
    const res = await internal(`/internal/phones/${ios.phoneId}/learn-share`, { method: "POST", body: JSON.stringify({ x: 0.5, y: 0.587 }) });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(PhoneSummary.parse(await res.json()).autoShare).toBe("ready");
    const cmd = await internal(`/internal/phones/${ios.phoneId}/command`, { method: "POST", body: JSON.stringify({ cmd: { op: "key", key: "h", mods: ["GUI"] } }) });
    expect(cmd.status, await cmd.clone().text()).toBe(200);
    expect(clickerCmds(ios.bridge).at(-1)).toMatchObject({ op: "key", key: "h" });
    expect((await internal(`/internal/phones/${ios.phoneId}/command`, { method: "POST", body: JSON.stringify({ cmd: { op: "type_secret", phoneId: ios.phoneId } }) })).status).toBe(400);
    expect((await exports.default.fetch(`${BASE}/internal/phones/${ios.phoneId}/lock`, { method: "POST" })).status).toBe(401);
  });
});

describe("PUT /api/phones/:phoneId/passcode", () => {
  it("hands the code to the Clicker (set_secret, acked) → 204; stores only the ENTER bit; the code is nowhere on the server", async () => {
    const r = await unattendedRig("android");
    const code = "481516";
    const res = await put(`/api/phones/${r.phoneId}/passcode`, { passcode: code });
    expect(res.status, await res.clone().text()).toBe(204);
    expect(clickerCmds(r.bridge).filter((c) => c.op === "set_secret")).toEqual([{ op: "set_secret", phoneId: r.phoneId, text: code }]);
    expect(await phoneStatus(r)).toMatchObject({ passcode: true });
    expect((await env.DB.prepare("SELECT unlock_enter FROM phones WHERE id = ?").bind(r.phoneId).first())).toEqual({ unlock_enter: 0 });
    // Nowhere in D1, nor in the hub's own storage.
    for (const table of ["phones", "rigs", "runs", "run_events", "approvals"]) {
      const rows = await env.DB.prepare(`SELECT * FROM ${table}`).all();
      expect(JSON.stringify(rows.results)).not.toContain(code);
    }
    await runInDurableObject(r.hub, (_h: DeviceHub, state: DurableObjectState) => {
      const dump = JSON.stringify(state.storage.sql.exec("SELECT * FROM hub_state").toArray());
      expect(dump).not.toContain(code);
    });
    // A code that isn't 4 or 6 digits needs ENTER; "" forgets it.
    expect((await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "pass1234" })).status).toBe(204);
    expect((await env.DB.prepare("SELECT unlock_enter FROM phones WHERE id = ?").bind(r.phoneId).first())).toEqual({ unlock_enter: 1 });
    expect((await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "" })).status).toBe(204);
    expect((await env.DB.prepare("SELECT unlock_enter FROM phones WHERE id = ?").bind(r.phoneId).first())).toEqual({ unlock_enter: null });
    expect(await phoneStatus(r)).toMatchObject({ passcode: false });
  });

  it("older firmware → 422; no Clicker → needs_clicker; Clicker offline → bridge_offline; a refused ack → 500; bad body → 400", async () => {
    const old = await unattendedRig("android", { fw: "0.3.4" });
    await expectError(await put(`/api/phones/${old.phoneId}/passcode`, { passcode: "1234" }), 422, "unsupported_on_platform",
      "Update the Phonepilot Keyboard to 0.3.5 so it can unlock this phone.");
    expect(clickerCmds(old.bridge).filter((c) => c.op === "set_secret")).toEqual([]);
    const solo = await (await apiPost("/api/phones", { name: "Solo" })).json() as { phoneId: string };
    await expectError(await put(`/api/phones/${solo.phoneId}/passcode`, { passcode: "1234" }), 409, "needs_clicker");
    const r = await unattendedRig("android");
    r.ackErr.fn = (c) => (c.op === "set_secret" ? "internal" : undefined);
    await expectError(await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "1234" }), 500, "internal", "The Phonepilot Keyboard couldn't save the unlock code. Try again.");
    await expectError(await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "ü" }), 400, "bad_request");
    r.bridge.ws.close();
    await waitFor(async () => !(await r.hub.status()).bridge.online);
    await expectError(await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "1234" }), 503, "bridge_offline");
  });
});

describe("unlock and the attempt limit", () => {
  it("POST …/unlock (iPhone sharing, no state): wake key, GUI+H, type_secret (ENTER per the stored bit); at most 3 per 15 minutes, whoever asks", async () => {
    const r = await unattendedRig("ios", { secrets: true });
    let bot = await openPhoneBot(r, "ios");
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "1234" });
    for (let i = 0; i < UNLOCK_MAX_ATTEMPTS - 1; i++) {
      const res = await apiPost(`/api/phones/${r.phoneId}/unlock`);
      expect(res.status, await res.clone().text()).toBe(200);
      // The iPhone reports no lock state: only coming online again is evidence that it opened (else the stop after
      // two tries would hold the next one; unlockStop.test.ts).
      bot.socket.ws.close();
      await waitFor(async () => !(await r.hub.status()).phone.online);
      bot = await openPhoneBot(r, "ios");
    }
    expect(ops(r).filter((o) => o !== "set_secret").slice(0, 6)).toEqual(["key:RIGHT", "key:h+GUI", "key:ESC", "key:ESC", "type_secret", "key:RIGHT"]);
    expect(clickerCmds(r.bridge).filter((c) => c.op === "type_secret")[0]).toEqual({ op: "type_secret", phoneId: r.phoneId, enter: false, charDelayMs: 60 });
    // The AI's unlock counts against the same limit.
    const ai = await internal(`/internal/rigs/${r.rigId}/unlock`, { method: "POST", body: JSON.stringify({ runId: "r-unlock" }) });
    expect(ai.status, await ai.clone().text()).toBe(200);
    const name = await phoneName(r);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/unlock`), 409, "phone_locked",
      `The unlock code was typed on ${name} 3 times in the last 15 minutes. So it doesn't lock itself out, try again in 15 minutes, or unlock it by hand.`);
    expect(clickerCmds(r.bridge).filter((c) => c.op === "type_secret")).toHaveLength(UNLOCK_MAX_ATTEMPTS);
    // A bring-up of an iPhone that is sharing types no code blind, so it isn't held by the limit.
    await r.hub.wakePhone(r.phoneId, {});
    expect(clickerCmds(r.bridge).filter((c) => c.op === "type_secret")).toHaveLength(UNLOCK_MAX_ATTEMPTS);
  });

  it("no code on the Clicker → phone_locked with what to do", async () => {
    const r = await unattendedRig("ios");
    const name = await phoneName(r);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/unlock`), 409, "phone_locked",
      `${name} is locked and the Phonepilot Keyboard has no unlock code for it. Save one on the website, or unlock it by hand.`);
    expect(clickerCmds(r.bridge)).toEqual([]);
  });

  it("Android with caps.wake: the app's wake brings up the prompt; a code the phone refuses → phone_locked", async () => {
    const r = await unattendedRig("android", { secrets: true });
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: true, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "locked");
    const name = await phoneName(r);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/unlock`), 409, "phone_locked",
      `The unlock code didn't work on ${name}. Check the code saved on the website, or unlock it by hand.`);
    expect(ops(r)).toEqual(["type_secret"]);
    // It works when the phone reports unlocked.
    r.ackErr.fn = (c) => { if (c.op === "type_secret") setTimeout(() => bot.sendState({ screenOn: true, locked: false, secure: true }), 20); return undefined; };
    expect((await apiPost(`/api/phones/${r.phoneId}/unlock`)).status).toBe(200);
  });
});

describe("POST …/lock", () => {
  it("POWER when the screen is on or unknown, nothing when the app says it's off; older firmware → 422", async () => {
    const r = await unattendedRig("android");
    expect((await apiPost(`/api/phones/${r.phoneId}/lock`)).status).toBe(200);
    expect(ops(r)).toEqual(["consumer:POWER"]);
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: false, locked: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "off");
    expect((await apiPost(`/api/phones/${r.phoneId}/lock`)).status).toBe(200);
    expect(ops(r)).toEqual(["consumer:POWER"]);
    const old = await unattendedRig("android", { fw: "0.3.4" });
    await expectError(await apiPost(`/api/phones/${old.phoneId}/lock`), 422, "unsupported_on_platform");
    // An iPhone ignores POWER (measured on iOS 27): CTRL+GUI+Q, the keyboard's Lock Screen shortcut.
    const ios = await unattendedRig("ios");
    expect((await apiPost(`/api/phones/${ios.phoneId}/lock`)).status).toBe(200);
    expect(ops(ios)).toEqual(["key:q+CTRL+GUI"]);
    // POWER through a generic route also needs the new firmware.
    expect((await apiPost(`/api/phones/${old.phoneId}/command`, { cmd: { op: "consumer", usage: "POWER" } })).status).toBe(422);
  });
});

describe("bring-up (POST …/wake)", () => {
  it("preconditions keep their sentences: no Clicker, Clicker offline, Clicker not connected over Bluetooth", async () => {
    const solo = await (await apiPost("/api/phones", { name: "Solo2" })).json() as { phoneId: string };
    await expectError(await apiPost(`/api/phones/${solo.phoneId}/wake`), 409, "needs_clicker", "Attach a Phonepilot Keyboard so the AI can work on this phone.");
    const r = await unattendedRig("android");
    r.bridge.send({ t: "evt", kind: "ble_disconnected" });
    await waitFor(async () => !(await phoneStatus(r)).clickerConnected);
    const name = await phoneName(r);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "bridge_offline",
      `The Phonepilot Keyboard isn't connected to ${name} over Bluetooth. Keep it close to the phone, then try again.`);
    r.bridge.ws.close();
    await waitFor(async () => !(await r.hub.status()).bridge.online);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "bridge_offline",
      "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi, then try again.");
  });

  it("Android already on and unlocked: no Clicker command, no waking, one live frame", async () => {
    const r = await unattendedRig("android", { secrets: true });
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: true, locked: false, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "on");
    const rec = await stepRecorder(r);
    const res = await apiPost(`/api/phones/${r.phoneId}/wake`);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(PhoneSummary.parse(await res.json())).toMatchObject({ screen: "on", bringUp: null });
    expect(ops(r)).toEqual([]);
    // Only the check frame's keep-awake (keepAwakeS, not answered-for): the bring-up itself sent no wake.
    expect(bot.socket.all((m) => m.t === "wake_req").length).toBeLessThanOrEqual(1);
    expect(bot.socket.all((m) => m.t === "frame_req")).toHaveLength(1);
    await waitFor(() => rec.cleared());
    expect(rec.steps).toEqual(["checking"]);
  });

  it("Android dark and locked (secure): waking (wake_req) → unlocking (one type_secret) → checking; steps pushed, then cleared", async () => {
    const r = await unattendedRig("android", { secrets: true });
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: false, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "off");
    bot.onWake = (id) => {
      bot.state = { screenOn: true, locked: true, secure: true };
      bot.socket.send({ t: "wake", id, ok: true, screenOn: true, locked: true });
    };
    r.ackErr.fn = (c) => { if (c.op === "type_secret") setTimeout(() => bot.sendState({ screenOn: true, locked: false, secure: true }), 20); return undefined; };
    const rec = await stepRecorder(r);
    const res = await apiPost(`/api/phones/${r.phoneId}/wake`);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(ops(r)).toEqual(["type_secret"]);
    expect(clickerCmds(r.bridge).find((c) => c.op === "type_secret")).toMatchObject({ enter: true }); // no bit stored → ENTER
    expect(bot.socket.all((m) => m.t === "wake_req")).toHaveLength(1);
    expect(bot.socket.all((m) => m.t === "wake_req")[0]).toMatchObject({ wake: true }); // a real wake
    await waitFor(() => rec.cleared());
    expect(rec.steps).toEqual(["waking", "unlocking", "checking"]);
    expect((await r.hub.status()).bringUp).toBeNull();
  });

  it("Android locked with no code saved → phone_locked; not secure → the swipe instead of a code", async () => {
    const r = await unattendedRig("android");
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: true, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "locked");
    const name = await phoneName(r);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 409, "phone_locked",
      `${name} is locked and the Phonepilot Keyboard has no unlock code for it. Save one on the website, or unlock it by hand.`);
    bot.sendState({ screenOn: true, locked: true, secure: false });
    await waitFor(async () => (await phoneStatus(r)).screen === "locked");
    r.ackErr.fn = (c) => { if (c.op === "swipe") setTimeout(() => bot.sendState({ screenOn: true, locked: false, secure: false }), 20); return undefined; };
    expect((await apiPost(`/api/phones/${r.phoneId}/wake`)).status).toBe(200);
    expect(ops(r)).toEqual(["swipe"]);
    // unlock false: no code typed, and a phone that stays locked answers phone_locked.
    bot.sendState({ screenOn: true, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "locked");
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`, { unlock: false }), 409, "phone_locked",
      `${name} is still on its lock screen. Unlock it by hand, or try again.`);
  });

  it("phone online without state (iPhone sharing): the wake key, then a check; no code typed blind", async () => {
    const r = await unattendedRig("ios", { secrets: true });
    const bot = await openPhoneBot(r, "ios");
    expect((await apiPost(`/api/phones/${r.phoneId}/wake`)).status).toBe(200);
    expect(ops(r)).toEqual(["key:RIGHT"]);
    expect(bot.socket.all((m) => m.t === "frame_req")).toHaveLength(1);
  });

  it("iPhone offline without a learned share point → phone_offline that says what to do once", async () => {
    const r = await unattendedRig("ios", { secrets: true });
    const name = await phoneName(r);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline",
      `${name} can't start showing its screen by itself yet. Start it once by hand in the Phonepilot app, then choose Teach on the website.`);
    expect(ops(r)).toEqual([]);
  });

  it("iPhone offline, 4-digit code: wake, GUI+H, code (no ENTER), open PhoneBridge, share-prompt, sheet wait, tap, hello, check, home", async () => {
    const r = await unattendedRig("ios", { secrets: true });
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "1234" });
    await apiPost(`/api/phones/${r.phoneId}/learn-share`, { x: 0.5, y: 0.86 });
    const rec = await stepRecorder(r);
    // The fake iPhone: PhoneBridge reports its sheet once ENTER opened it; the tap on the point starts sharing.
    r.ackErr.fn = (c) => {
      if (c.op === "key" && c.key === "ENTER") {
        setTimeout(() => void appPost("/app/share-prompt", r.phoneToken, { state: "shown" }), 10);
      }
      if (c.op === "tap" && c.x === 0.5 && c.y === 0.86) {
        setTimeout(() => void openPhone(r.rigId, r.phoneToken, "ios").then((s) => phoneBot(s)), 10);
      }
      return undefined;
    };
    const res = await apiPost(`/api/phones/${r.phoneId}/wake`);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(PhoneSummary.parse(await res.json())).toMatchObject({ online: true, autoShare: "ready", bringUp: null });
    expect(ops(r).filter((o) => o !== "set_secret")).toEqual(["key:RIGHT", "key:h+GUI", "key:ESC", "key:ESC", "type_secret",
      "key:h+GUI", "key:ESC", "key:ESC", "key: +GUI", "type", "key:ENTER", "tap", "key:h+GUI", "key:ESC", "key:ESC"]);
    expect(clickerCmds(r.bridge).find((c) => c.op === "type_secret")).toMatchObject({ enter: false });
    expect(clickerCmds(r.bridge).find((c) => c.op === "type")).toMatchObject({ text: "Phonepilot" });
    await waitFor(() => rec.cleared());
    expect(rec.steps).toEqual(["waking", "unlocking", "opening_app", "starting_share", "checking"]);
  });

  it("iPhone offline, the app was in front at the lock: it says shown right after the code, so no Spotlight, straight to the tap", async () => {
    const r = await unattendedRig("ios", { secrets: true });
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "123456" });
    await apiPost(`/api/phones/${r.phoneId}/learn-share`, { x: 0.5, y: 0.587 });
    // Measured on iOS 27: unlocking brings the app back to the front, and it brings its sheet up by itself.
    r.ackErr.fn = (c) => {
      if (c.op === "type_secret") setTimeout(() => void appPost("/app/share-prompt", r.phoneToken, { state: "shown" }), 10);
      if (c.op === "tap" && c.x === 0.5 && c.y === 0.587) setTimeout(() => void openPhone(r.rigId, r.phoneToken, "ios").then((s) => phoneBot(s)), 10);
      return undefined;
    };
    const res = await apiPost(`/api/phones/${r.phoneId}/wake`);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(ops(r).filter((o) => o !== "set_secret")).toEqual(["key:RIGHT", "key:h+GUI", "key:ESC", "key:ESC", "type_secret",
      "tap", "key:h+GUI", "key:ESC", "key:ESC"]);
  });

  it("iPhone offline, Face ID opens it while the keypad is awaited and the app says shown: no code typed", async () => {
    const r = await unattendedRig("ios", { secrets: true });
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "123456" });
    await apiPost(`/api/phones/${r.phoneId}/learn-share`, { x: 0.5, y: 0.587 });
    let escs = 0;
    r.ackErr.fn = (c) => {
      if (c.op === "key" && c.key === "ESC" && ++escs === 1) void appPost("/app/share-prompt", r.phoneToken, { state: "shown" });
      if (c.op === "tap" && c.x === 0.5 && c.y === 0.587) setTimeout(() => void openPhone(r.rigId, r.phoneToken, "ios").then((s) => phoneBot(s)), 10);
      return undefined;
    };
    const res = await apiPost(`/api/phones/${r.phoneId}/wake`);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(ops(r).filter((o) => o !== "set_secret")).toEqual(["key:RIGHT", "key:h+GUI", "key:ESC", "key:ESC", "tap", "key:h+GUI", "key:ESC", "key:ESC"]);
  });

  it("iPhone offline, the sheet shows but sharing never starts: one more round from opening_app, then phone_offline", async () => {
    const r = await unattendedRig("ios");
    await apiPost(`/api/phones/${r.phoneId}/learn-share`, { x: 0.4, y: 0.8 });
    const name = await phoneName(r);
    r.ackErr.fn = (c) => {
      if (c.op === "key" && c.key === "ENTER") setTimeout(() => void appPost("/app/share-prompt", r.phoneToken, { state: "shown" }), 10);
      return undefined;
    };
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline",
      `${name} didn't start showing its screen. Open Phonepilot on it and tap Show screen to the AI.`);
    expect(ops(r)).toEqual(["key:RIGHT", "key:h+GUI", "key:ESC", "key:ESC", "key: +GUI", "type", "key:ENTER", "tap", "key:h+GUI", "key:ESC", "key:ESC", "key: +GUI", "type", "key:ENTER", "tap"]);
  });

  it("Android offline, 4-digit code: wake, HOME, swipe, type_secret (no ENTER), wait for the socket, check; still offline → phone_offline", async () => {
    const r = await unattendedRig("android", { secrets: true });
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "1234" });
    r.ackErr.fn = (c) => {
      if (c.op === "type_secret") setTimeout(() => void openPhone(r.rigId, r.phoneToken, "android").then((s) => phoneBot(s)), 10);
      return undefined;
    };
    expect((await apiPost(`/api/phones/${r.phoneId}/wake`)).status).toBe(200);
    expect(ops(r).filter((o) => o !== "set_secret")).toEqual(["key:RIGHT", "consumer:HOME", "swipe", "type_secret"]);
    expect(clickerCmds(r.bridge).find((c) => c.op === "type_secret")).toMatchObject({ enter: false });
    const q = await unattendedRig("android");
    await expectError(await apiPost(`/api/phones/${q.phoneId}/wake`), 503, "phone_offline", "The phone isn't connected. Open Phonepilot on it.");
    expect(ops(q)).toEqual(["key:RIGHT"]);
  });

  it("a second caller joins the bring-up in progress (one sequence); the internal route answers RigStatus", async () => {
    const r = await unattendedRig("ios");
    await openPhoneBot(r, "ios");
    const [a, b, c] = await Promise.all([apiPost(`/api/phones/${r.phoneId}/wake`), apiPost(`/api/phones/${r.phoneId}/wake`),
      internal(`/internal/rigs/${r.rigId}/wake`, { method: "POST", body: JSON.stringify({ runId: "r-wake" }) })]);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(ops(r)).toEqual(["key:RIGHT"]);
    expect(((await c.json()) as RigStatus).rigId).toBe(r.rigId);
  });
});

describe("the bring-up by itself (a task's request)", () => {
  it("a frame with runId on an offline phone runs one bring-up, at most once a minute; plain frames and live frames never do", async () => {
    const r = await unattendedRig("android");
    expect(hubErrorCode(await rejection(r.hub.getFrame({ settleMs: 0 })))).toBe("phone_offline");
    expect(hubErrorCode(await rejection(r.hub.liveFrame({})))).toBe("phone_offline");
    expect(ops(r)).toEqual([]);
    expect(hubErrorCode(await rejection(r.hub.getFrame({ settleMs: 0, runId: "r-auto" })))).toBe("phone_offline");
    expect(ops(r)).toEqual(["key:RIGHT"]);
    expect(hubErrorCode(await rejection(r.hub.getFrame({ settleMs: 0, runId: "r-auto" })))).toBe("phone_offline");
    expect(ops(r)).toEqual(["key:RIGHT"]);
    await runInDurableObject(r.hub, (h: DeviceHub) => { h.bringUpTiming = { ...h.bringUpTiming, autoCooldownMs: 0 }; });
    await rejection(r.hub.getFrame({ settleMs: 0, runId: "r-auto" }));
    expect(ops(r)).toEqual(["key:RIGHT", "key:RIGHT"]);
  });

  it("a locked Android phone is woken and unlocked before the task's frame; then the frame is taken", async () => {
    const r = await unattendedRig("android", { secrets: true });
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: true, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "locked");
    r.ackErr.fn = (c) => { if (c.op === "type_secret") setTimeout(() => bot.sendState({ screenOn: true, locked: false, secure: true }), 20); return undefined; };
    const frame = await r.hub.getFrame({ settleMs: 0, runId: "r-locked" });
    expect(frame.w).toBe(720);
    expect(ops(r)).toEqual(["type_secret"]);
    // A command (no socket needed) on a phone that is on and unlocked goes straight through.
    await r.hub.sendCommand({ cmd: { op: "tap", x: 0.5, y: 0.5 }, runId: "r-locked" });
    expect(ops(r)).toEqual(["type_secret", "tap"]);
  });
});

describe("POST /app/share-prompt", () => {
  it("204 for shown / stopped; 400 otherwise; 401 without a phone token", async () => {
    const r = await unattendedRig("ios");
    expect((await appPost("/app/share-prompt", r.phoneToken, { state: "shown" })).status).toBe(204);
    expect((await appPost("/app/share-prompt", r.phoneToken, { state: "stopped" })).status).toBe(204);
    expect((await appPost("/app/share-prompt", r.phoneToken, { state: "maybe" })).status).toBe(400);
    expect((await appPost("/app/share-prompt", "nope", { state: "shown" })).status).toBe(401);
  });
});

describe("POST …/learn-share (iPhone, while sharing)", () => {
  const box = (text: string, x: number, y: number) => ({ text, x, y, w: 0.4, h: 0.05, conf: 0.95 });

  // iOS 27 as measured on an iPhone 16 Pro (2026-11-26): iOS's sheet is in the shared picture, titled "Screen Sharing",
  // its button "Stop Sharing" (which contains the app's own "Stop sharing"); the home key closes it and sharing goes on.
  it("opens PhoneBridge, taps Stop sharing, stores iOS's Stop Sharing point, closes the sheet with the home key, goes home", async () => {
    const r = await unattendedRig("ios");
    const bot = await openPhoneBot(r, "ios");
    let phase: "app" | "sheet" | "closed" = "app";
    bot.ocr = () => (phase === "app" ? [box("Phonepilot", 0.1, 0.1), box("Stop sharing", 0.3, 0.32)]
      : phase === "sheet" ? [box("Screen Sharing", 0.35, 0.457), box("Phonepilot", 0.31, 0.508), box("Stop Sharing", 0.379, 0.578)] : []);
    r.ackErr.fn = (c) => {
      if (c.op === "tap" && phase === "app") phase = "sheet";
      else if (c.op === "key" && c.key === "h" && phase === "sheet") phase = "closed";
      return undefined;
    };
    const res = await apiPost(`/api/phones/${r.phoneId}/learn-share`);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(PhoneSummary.parse(await res.json()).autoShare).toBe("ready");
    const row = await env.DB.prepare("SELECT share_x, share_y FROM phones WHERE id = ?").bind(r.phoneId).first<{ share_x: number; share_y: number }>();
    expect(row!.share_x).toBeCloseTo(0.579);
    expect(row!.share_y).toBeCloseTo(0.603);
    const taps = clickerCmds(r.bridge).filter((c) => c.op === "tap");
    expect(taps).toHaveLength(1);
    expect(taps[0]).toMatchObject({ x: expect.closeTo(0.5, 5), y: expect.closeTo(0.345, 5) });
    expect(ops(r)).not.toContain("swipe");
    expect(ops(r).slice(-3)).toEqual(["key:h+GUI", "key:ESC", "key:ESC"]);
    expect(bot.socket.all((m) => m.t === "frame_req" && m.ocr === true)).toHaveLength(3);
  });

  it("older iOS words (Screen Broadcast / Stop Broadcast) count too", async () => {
    const r = await unattendedRig("ios");
    const bot = await openPhoneBot(r, "ios");
    let phase: "app" | "sheet" | "closed" = "app";
    bot.ocr = () => (phase === "app" ? [box("Stop sharing", 0.3, 0.6)]
      : phase === "sheet" ? [box("Screen Broadcast", 0.3, 0.5), box("Stop Broadcast", 0.3, 0.8)] : []);
    r.ackErr.fn = (c) => {
      if (c.op === "tap" && phase === "app") phase = "sheet";
      else if (c.op === "key" && phase === "sheet") phase = "closed";
      return undefined;
    };
    expect((await apiPost(`/api/phones/${r.phoneId}/learn-share`)).status).toBe(200);
    const row = await env.DB.prepare("SELECT share_y FROM phones WHERE id = ?").bind(r.phoneId).first<{ share_y: number }>();
    expect(row!.share_y).toBeCloseTo(0.825);
  });

  it("the app's own Stop sharing is never taken for iOS's button (no sheet title → not found, nothing stored)", async () => {
    const r = await unattendedRig("ios");
    const bot = await openPhoneBot(r, "ios");
    bot.ocr = () => [box("Stop sharing", 0.3, 0.32)];
    expect((await apiPost(`/api/phones/${r.phoneId}/learn-share`)).status).toBe(404);
    const row = await env.DB.prepare("SELECT share_x FROM phones WHERE id = ?").bind(r.phoneId).first<{ share_x: number | null }>();
    expect(row!.share_x).toBeNull();
    expect(clickerCmds(r.bridge).filter((c) => c.op === "tap")).toHaveLength(1);
  });

  it("the sheet still up after the home key: a tap on the backdrop below it, then a swipe down", async () => {
    const r = await unattendedRig("ios");
    const bot = await openPhoneBot(r, "ios");
    let tapped = false;
    bot.ocr = () => (tapped ? [box("Screen Sharing", 0.35, 0.457), box("Stop Sharing", 0.379, 0.578)] : [box("Stop sharing", 0.3, 0.32)]);
    r.ackErr.fn = (c) => { if (c.op === "tap") tapped = true; return undefined; };
    expect((await apiPost(`/api/phones/${r.phoneId}/learn-share`)).status).toBe(200);
    const taps = clickerCmds(r.bridge).filter((c) => c.op === "tap");
    expect(taps[1]).toMatchObject({ x: 0.5, y: 0.85 });
    expect(ops(r)).toContain("swipe");
  });

  it("says which step failed; Android → 422; not sharing → phone_offline; half a point → 400", async () => {
    const r = await unattendedRig("ios");
    const name = await phoneName(r);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/learn-share`), 503, "phone_offline");
    const bot = await openPhoneBot(r, "ios");
    bot.ocr = () => [box("Settings", 0.1, 0.1)];
    await expectError(await apiPost(`/api/phones/${r.phoneId}/learn-share`), 404, "not_found",
      `Couldn't find the Stop sharing button in the Phonepilot app on ${name}. Check that it is showing its screen and the Phonepilot app is up to date, or mark the Start Sharing button by hand on the website.`);
    bot.ocr = () => [box("Stop sharing", 0.3, 0.6)];
    await expectError(await apiPost(`/api/phones/${r.phoneId}/learn-share`), 404, "not_found",
      `Couldn't find the Stop Sharing button of the iPhone's screen sharing sheet on ${name} after tapping Stop sharing. Mark the Start Sharing button by hand on the website.`);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/learn-share`, { x: 0.5 }), 400, "bad_request");
    const a = await unattendedRig("android");
    await expectError(await apiPost(`/api/phones/${a.phoneId}/learn-share`, { x: 0.5, y: 0.5 }), 422, "unsupported_on_platform", "Only an iPhone needs this.");
    await sleep(10);
  });
});

const tap = { op: "tap", x: 0.5, y: 0.5 } as const;
async function unlockTries(r: Rig): Promise<number[]> {
  return runInDurableObject(r.hub, (h: DeviceHub) =>
    (h as unknown as { state(): { unlockTries: Record<string, number[]> } }).state().unlockTries[r.phoneId] ?? []);
}

describe("the unlock code goes only where it should (reported state)", () => {
  it("unlock on an Android phone that isn't locked after the wake: success, no keys, no attempt counted", async () => {
    const r = await unattendedRig("android", { secrets: true });
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: false, locked: false, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "off");
    bot.onWake = (id) => {
      bot.state = { screenOn: true, locked: false, secure: true };
      bot.socket.send({ t: "wake", id, ok: true, screenOn: true, locked: false });
    };
    const res = await apiPost(`/api/phones/${r.phoneId}/unlock`);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(PhoneSummary.parse(await res.json()).screen).toBe("on");
    expect(ops(r)).toEqual([]);
    expect(bot.socket.all((m) => m.t === "wake_req")).toEqual([expect.objectContaining({ wake: true })]);
    expect(await unlockTries(r)).toEqual([]);
  });

  it("a wake the app refuses (ok:false) falls back to the wake key; the code goes in only once the phone says lit and locked, after HOME + swipe", async () => {
    const r = await unattendedRig("android", { secrets: true });
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "123456" });
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: false, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "off");
    bot.onWake = (id) => bot.socket.send({ t: "wake", id, ok: false, screenOn: false, locked: true });
    let litWhenTyped: boolean | null = null;
    r.ackErr.fn = (c) => {
      if (c.op === "key" && c.key === "RIGHT") setTimeout(() => bot.sendState({ screenOn: true, locked: true, secure: true }), 10);
      if (c.op === "type_secret") {
        litWhenTyped = bot.state?.screenOn ?? null;
        setTimeout(() => bot.sendState({ screenOn: true, locked: false, secure: true }), 10);
      }
      return undefined;
    };
    const res = await apiPost(`/api/phones/${r.phoneId}/wake`);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(ops(r).filter((o) => o !== "set_secret")).toEqual(["key:RIGHT", "consumer:HOME", "swipe", "type_secret"]);
    expect(litWhenTyped).toBe(true);
  });

  it("a phone that won't turn its screen on: a plain sentence and no code typed (wake, unlock; no answer at all too)", async () => {
    const r = await unattendedRig("android", { secrets: true });
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: false, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "off");
    const name = await phoneName(r);
    const sentence = `${name} didn't turn its screen on. Check that it is charged, then try again.`;
    bot.onWake = (id) => bot.socket.send({ t: "wake", id, ok: false, screenOn: false, locked: true });
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline", sentence);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/unlock`), 503, "phone_offline", sentence);
    bot.onWake = () => undefined;
    await expectError(await apiPost(`/api/phones/${r.phoneId}/unlock`), 503, "phone_offline", sentence);
    expect(ops(r)).toEqual(["key:RIGHT", "key:RIGHT", "key:RIGHT"]);
  });

  it("checking fails on a phone that says its screen is off: a black frame isn't success", async () => {
    const r = await unattendedRig("android", { secrets: true });
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: false, locked: false, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "off");
    // The app says it woke, then the screen goes dark again before the check frame.
    bot.onWake = (id) => {
      bot.socket.send({ t: "wake", id, ok: true, screenOn: true, locked: false });
      bot.sendState({ screenOn: false, locked: false, secure: true });
    };
    const name = await phoneName(r);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline",
      `${name} didn't turn its screen on. Check that it is charged, then try again.`);
    expect(bot.socket.all((m) => m.t === "frame_req")).toHaveLength(1);
  });

  it("a code the Keyboard refuses while one is saved for this phone: it is on another phone right now", async () => {
    const r = await unattendedRig("ios", { secrets: true });
    await openPhoneBot(r, "ios");
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "1234" });
    r.ackErr.fn = (c) => (c.op === "type_secret" ? "bad_command" : undefined);
    const name = await phoneName(r);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/unlock`), 409, "phone_locked",
      `The Phonepilot Keyboard is connected to another phone right now, so it didn't type the unlock code on ${name}. Try again in a moment, or tap Use it here on ${name}.`);
  });
});

describe("blind paths: the go-home key first, no SPACE, a code that needs ENTER is never typed blind", () => {
  it("Android offline with a code that needs ENTER: no code typed; the failure says when it is typed; Unlock refuses too", async () => {
    const r = await unattendedRig("android", { secrets: true });
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "pass1234" });
    const name = await phoneName(r);
    const needsScreen = `The unlock code for ${name} is only typed when its lock screen can be seen, so use Unlock once its screen shows.`;
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline", `The phone isn't connected. Open Phonepilot on it. ${needsScreen}`);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/unlock`), 409, "phone_locked", needsScreen);
    expect(ops(r).filter((o) => o !== "set_secret")).toEqual(["key:RIGHT"]);
    // Saved before the ENTER bit existed (not known): the same.
    const q = await unattendedRig("android", { secrets: true });
    await expectError(await apiPost(`/api/phones/${q.phoneId}/unlock`), 409, "phone_locked");
    expect(ops(q)).toEqual([]);
  });

  it("Unlock on an offline Android phone with a 6-digit code: wake, HOME, swipe, the code without ENTER", async () => {
    const r = await unattendedRig("android", { secrets: true });
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "123456" });
    expect((await apiPost(`/api/phones/${r.phoneId}/unlock`)).status).toBe(200);
    expect(ops(r).filter((o) => o !== "set_secret")).toEqual(["key:RIGHT", "consumer:HOME", "swipe", "type_secret"]);
    expect(clickerCmds(r.bridge).find((c) => c.op === "type_secret")).toMatchObject({ enter: false });
  });

  it("Unlock on an iPhone that is sharing (the caller sees the lock screen): any code, ENTER per the bit", async () => {
    const r = await unattendedRig("ios", { secrets: true });
    await openPhoneBot(r, "ios");
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "pass1234" });
    expect((await apiPost(`/api/phones/${r.phoneId}/unlock`)).status).toBe(200);
    expect(ops(r).filter((o) => o !== "set_secret")).toEqual(["key:RIGHT", "key:h+GUI", "key:ESC", "key:ESC", "type_secret"]);
    expect(clickerCmds(r.bridge).find((c) => c.op === "type_secret")).toMatchObject({ enter: true });
  });
});

describe("iPhone: Start Broadcast only once its sheet is up, never while sharing", () => {
  it("the phone coming online after the app opens (no share prompt) means no tap at all", async () => {
    const r = await unattendedRig("ios");
    await apiPost(`/api/phones/${r.phoneId}/learn-share`, { x: 0.5, y: 0.86 });
    r.ackErr.fn = (c) => {
      if (c.op === "key" && c.key === "ENTER") setTimeout(() => void openPhone(r.rigId, r.phoneToken, "ios").then((s) => phoneBot(s)), 10);
      return undefined;
    };
    const res = await apiPost(`/api/phones/${r.phoneId}/wake`);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(ops(r)).toEqual(["key:RIGHT", "key:h+GUI", "key:ESC", "key:ESC", "key: +GUI", "type", "key:ENTER", "key:h+GUI", "key:ESC", "key:ESC"]);
  });

  it("taps only after the sheet had time to slide in; not when the phone comes online meanwhile", async () => {
    const r = await unattendedRig("ios");
    await apiPost(`/api/phones/${r.phoneId}/learn-share`, { x: 0.5, y: 0.86 });
    await runInDurableObject(r.hub, (h: DeviceHub) => { h.bringUpTiming = { ...h.bringUpTiming, sheetSettleMs: 200 }; });
    let shownAt = 0;
    let tapAt = 0;
    r.ackErr.fn = (c) => {
      if (c.op === "key" && c.key === "ENTER") void appPost("/app/share-prompt", r.phoneToken, { state: "shown" }).then(() => { shownAt = Date.now(); });
      if (c.op === "tap") {
        tapAt = Date.now();
        setTimeout(() => void openPhone(r.rigId, r.phoneToken, "ios").then((s) => phoneBot(s)), 10);
      }
      return undefined;
    };
    expect((await apiPost(`/api/phones/${r.phoneId}/wake`)).status).toBe(200);
    expect(ops(r).filter((o) => o === "tap")).toHaveLength(1);
    expect(tapAt - shownAt).toBeGreaterThanOrEqual(150);

    const q = await unattendedRig("ios");
    await apiPost(`/api/phones/${q.phoneId}/learn-share`, { x: 0.5, y: 0.86 });
    await runInDurableObject(q.hub, (h: DeviceHub) => { h.bringUpTiming = { ...h.bringUpTiming, sheetSettleMs: 400 }; });
    q.ackErr.fn = (c) => {
      if (c.op === "key" && c.key === "ENTER") {
        void appPost("/app/share-prompt", q.phoneToken, { state: "shown" })
          .then(() => sleep(30)).then(() => openPhone(q.rigId, q.phoneToken, "ios")).then((s) => phoneBot(s));
      }
      return undefined;
    };
    expect((await apiPost(`/api/phones/${q.phoneId}/wake`)).status).toBe(200);
    expect(ops(q)).not.toContain("tap");
  });

  it("no share prompt in either round: no tap, and a sentence that names what to check", async () => {
    const r = await unattendedRig("ios");
    await apiPost(`/api/phones/${r.phoneId}/learn-share`, { x: 0.4, y: 0.8 });
    const name = await phoneName(r);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline",
      `${name} didn't offer to start showing its screen. In the Phonepilot app on it, check that Start sharing when Phonepilot opens is on, or open Phonepilot on it once by hand.`);
    expect(ops(r)).toEqual(["key:RIGHT", "key:h+GUI", "key:ESC", "key:ESC", "key: +GUI", "type", "key:ENTER", "key:h+GUI", "key:ESC", "key:ESC", "key: +GUI", "type", "key:ENTER"]);
  });
});

describe("Stop and the bring-up", () => {
  it("Stop aborts a bring-up in flight: paused, no more keys, keys released, bringUp cleared", async () => {
    const r = await unattendedRig("ios");
    await apiPost(`/api/phones/${r.phoneId}/learn-share`, { x: 0.5, y: 0.86 });
    await runInDurableObject(r.hub, (h: DeviceHub) => { h.bringUpTiming = { ...h.bringUpTiming, sharePromptMs: 5_000 }; });
    const name = await phoneName(r);
    const wake = apiPost(`/api/phones/${r.phoneId}/wake`);
    await waitFor(async () => (await r.hub.status()).bringUp?.step === "opening_app");
    const t0 = Date.now();
    await r.hub.stop();
    await expectError(await wake, 409, "paused", `Phonepilot stopped waking ${name}.`);
    expect(Date.now() - t0).toBeLessThan(2_000);
    await sleep(50);
    expect(ops(r)).not.toContain("tap");
    expect(ops(r).at(-1)).toBe("release_all");
    expect((await r.hub.status()).bringUp).toBeNull();
  });

  it("while stopped: a task's requests don't wake the phone, the AI's wake and unlock are refused, the owner's still work", async () => {
    const r = await unattendedRig("android", { secrets: true });
    await r.hub.stop();
    expect(hubErrorCode(await rejection(r.hub.getFrame({ settleMs: 0, runId: "r-paused" })))).toBe("phone_offline");
    expect(ops(r)).toEqual(["release_all"]);
    for (const action of ["wake", "unlock"]) {
      await expectError(await internal(`/internal/rigs/${r.rigId}/${action}`, { method: "POST", body: JSON.stringify({ runId: "r-paused" }) }),
        409, "paused", "The AI was stopped on this phone. Send the task again to carry on.");
    }
    const bot = await openPhoneBot(r, "android");
    bot.sendState({ screenOn: true, locked: false, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "on");
    // A task's frame works when the phone is up; it sends no keep-awake while stopped.
    expect((await r.hub.getFrame({ settleMs: 0, runId: "r-paused" })).w).toBe(720);
    expect(bot.socket.all((m) => m.t === "wake_req")).toEqual([]);
    expect((await apiPost(`/api/phones/${r.phoneId}/wake`)).status).toBe(200);
    expect((await apiPost(`/api/phones/${r.phoneId}/unlock`)).status).toBe(200);
  });

  it("a task's request waits for a bring-up at most until the bring-up's deadline", async () => {
    const r = await unattendedRig("android");
    await runInDurableObject(r.hub, (h: DeviceHub) => { h.bringUpTiming = { ...h.bringUpTiming, deadlineMs: 400 }; });
    r.ackDelay.fn = (c) => (c.op === "key" ? 2_500 : 0);
    const t0 = Date.now();
    const e = await rejection(r.hub.getFrame({ settleMs: 0, runId: "r-slow" }));
    expect(Date.now() - t0).toBeLessThan(1_500);
    expect(hubErrorCode(e)).toBe("timeout");
    await sleep(2_700); // the late ack arrives; the bring-up stops at its next step
    expect((await r.hub.status()).bringUp).toBeNull();
    expect(ops(r)).toEqual(["key:RIGHT"]);
  });
});

describe("nothing slips into a bring-up", () => {
  it("the owner's commands are refused (busy); the AI's wait and never land between the prompt keys and the code", async () => {
    const r = await unattendedRig("android", { secrets: true });
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "1234" });
    const name = await phoneName(r);
    let person: Promise<Response> | null = null;
    let ai: Promise<DeviceAck> | null = null;
    r.ackErr.fn = (c) => {
      if (c.op === "consumer" && c.usage === "HOME" && !person) {
        person = apiPost(`/api/phones/${r.phoneId}/command`, { cmd: tap });
        ai = r.hub.sendCommand({ cmd: { op: "tap", x: 0.1, y: 0.1 } });
      }
      if (c.op === "type_secret") setTimeout(() => void openPhone(r.rigId, r.phoneToken, "android").then((s) => phoneBot(s)), 30);
      return undefined;
    };
    const res = await apiPost(`/api/phones/${r.phoneId}/wake`);
    expect(res.status, await res.clone().text()).toBe(200);
    await expectError(await person!, 429, "busy", `Phonepilot is waking ${name}. Try again in a moment.`);
    expect((await ai!).ok).toBe(true);
    expect(ops(r).filter((o) => o !== "set_secret")).toEqual(["key:RIGHT", "consumer:HOME", "swipe", "type_secret", "tap"]);
    // Afterwards the owner's commands go through again.
    expect((await apiPost(`/api/phones/${r.phoneId}/command`, { cmd: tap })).status).toBe(200);
  });
});
