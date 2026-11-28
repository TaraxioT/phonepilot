// The stop after failures (UNLOCK_STOP_AFTER): after two unlock tries in a row with no evidence that the phone opened,
// the hub types no more unlock code and opens no app blind on that phone, whoever asks, until the code is saved again
// (or forgotten) or the phone shows it is open. What counts: cloud/src/hub/bringUp.ts (top of file).
import { runInDurableObject } from "cloudflare:test";
import { ApiError, hubErrorCode } from "@phonepilot/contracts";
import { UNLOCK_STOP_AFTER } from "@phonepilot/core";
import { describe, expect, it } from "vitest";
import type { DeviceHub } from "../../src/hub/DeviceHub.js";
import { api, internal } from "../routes/helpers.js";
import { apiPost, rejection, waitFor } from "../phones/helpers.js";
import { openPhone } from "./sockets.js";
import { clickerCmds, openPhoneBot, phoneBot, type PhoneBot, phoneStatus, type Rig, unattendedRig } from "./unattendedHelpers.js";

const put = (path: string, data: unknown) => api(path, { method: "PUT", body: JSON.stringify(data) });
async function expectError(res: Response, status: number, code: string, detail?: string): Promise<void> {
  expect(res.status, await res.clone().text()).toBe(status);
  const body = ApiError.parse(await res.json());
  expect(body.error).toBe(code);
  if (detail !== undefined) expect(body.detail).toBe(detail);
}
const ops = (r: Rig) => clickerCmds(r.bridge).filter((c) => c.op !== "set_secret").map((c) => (c.op === "key"
  ? `key:${String(c.key)}${(c.mods as string[]).length ? `+${(c.mods as string[]).join("+")}` : ""}`
  : c.op === "consumer" ? `consumer:${String(c.usage)}` : String(c.op)));
const typed = (r: Rig) => clickerCmds(r.bridge).filter((c) => c.op === "type_secret").length;
const wakeReqs = (bot: PhoneBot) => bot.socket.all((m) => m.t === "wake_req" && m.wake === true).length;
const stoppedTrying = (name: string) => `Phonepilot tried to unlock ${name} twice and it stayed locked, so it has stopped trying: more wrong `
  + "tries could lock the phone for a long time. Unlock it by hand, or save its unlock code again on the website.";
const stoppedOpening = (name: string) => `Phonepilot tried to open the Phonepilot app on ${name} twice and it didn't start showing its screen, so `
  + "it has stopped trying: if the phone is locked, more tries could lock it for a long time. Unlock it and open Phonepilot on it by hand, "
  + "or save its unlock code on the website.";

/** The stored count (the hub's durable storage, as a new instance after an eviction would read it). */
async function storedFails(r: Rig): Promise<number | undefined> {
  return runInDurableObject(r.hub, (_h: DeviceHub, state: DurableObjectState) => {
    const row = state.storage.sql.exec<{ v: string }>("SELECT v FROM hub_state WHERE k = 'state'").toArray()[0];
    return (JSON.parse(row!.v) as { unlockFails?: Record<string, number> }).unlockFails?.[r.phoneId];
  });
}

/** An Android phone with caps.wake, lit and locked (secure), a 6-digit code saved; the code it is sent never works. */
async function lockedAndroid(): Promise<{ r: Rig; bot: PhoneBot; name: string }> {
  const r = await unattendedRig("android", { secrets: true });
  await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "123456" });
  const bot = await openPhoneBot(r, "android");
  bot.sendState({ screenOn: true, locked: true, secure: true });
  await waitFor(async () => (await phoneStatus(r)).screen === "locked");
  return { r, bot, name: (await phoneStatus(r)).name };
}
const codeFailed = (name: string) => `The unlock code didn't work on ${name}. Check the code saved on the website, or unlock it by hand.`;
/** One bring-up on the locked Android phone whose code doesn't work: one try, phone_locked. */
async function failedTry(r: Rig, name: string): Promise<void> {
  await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 409, "phone_locked", codeFailed(name));
}

/** An offline iPhone with a learned share point that never offers to share (each bring-up fails). */
async function offlineIphone(opts: { code?: string } = {}): Promise<{ r: Rig; name: string }> {
  const r = await unattendedRig("ios", { secrets: opts.code !== undefined });
  if (opts.code !== undefined) await put(`/api/phones/${r.phoneId}/passcode`, { passcode: opts.code });
  await apiPost(`/api/phones/${r.phoneId}/learn-share`, { x: 0.5, y: 0.86 });
  return { r, name: (await phoneStatus(r)).name };
}
const sharePromptMissing = (name: string) => `${name} didn't offer to start showing its screen. In the Phonepilot app on it, check that `
  + "Start sharing when Phonepilot opens is on, or open Phonepilot on it once by hand.";

describe("the stop after failures: a phone that reports state", () => {
  it("two failed tries → the next bring-up (automatic, the owner's, the AI's) sends no code, still wakes, and says why", async () => {
    const { r, bot, name } = await lockedAndroid();
    for (let i = 0; i < UNLOCK_STOP_AFTER; i++) await failedTry(r, name);
    expect(typed(r)).toBe(2);
    expect(await storedFails(r)).toBe(2);
    const wakes = wakeReqs(bot);
    // The owner's Wake: wake_req still goes, no code.
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 409, "phone_locked", stoppedTrying(name));
    expect(wakeReqs(bot)).toBe(wakes + 1);
    // The automatic bring-up (a task's request).
    const e = await rejection(r.hub.getFrame({ settleMs: 0, runId: "r-stop" }));
    expect(hubErrorCode(e)).toBe("phone_locked");
    expect((e as Error).message).toContain(stoppedTrying(name));
    // The AI's wake.
    await expectError(await internal(`/internal/rigs/${r.rigId}/wake`, { method: "POST", body: JSON.stringify({ runId: "r-stop" }) }),
      409, "phone_locked", stoppedTrying(name));
    expect(typed(r)).toBe(2);
    // Nothing reached the Keyboard but the two codes (no HOME, no swipe, no code).
    expect(ops(r)).toEqual(["type_secret", "type_secret"]);
  });

  it("an explicit Unlock while stopped fails at once and sends nothing (owner and AI)", async () => {
    const { r, bot, name } = await lockedAndroid();
    for (let i = 0; i < UNLOCK_STOP_AFTER; i++) await failedTry(r, name);
    const before = clickerCmds(r.bridge).length;
    const wakes = wakeReqs(bot);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/unlock`), 409, "phone_locked", stoppedTrying(name));
    await expectError(await internal(`/internal/rigs/${r.rigId}/unlock`, { method: "POST", body: JSON.stringify({ runId: "r-u" }) }),
      409, "phone_locked", stoppedTrying(name));
    expect(clickerCmds(r.bridge).length).toBe(before);
    expect(wakeReqs(bot)).toBe(wakes);
  });

  it("a success in between starts the count over", async () => {
    const { r, bot, name } = await lockedAndroid();
    await failedTry(r, name);
    // This time the code works: the phone says unlocked after it.
    r.ackErr.fn = (c) => { if (c.op === "type_secret") setTimeout(() => bot.sendState({ screenOn: true, locked: false, secure: true }), 20); return undefined; };
    expect((await apiPost(`/api/phones/${r.phoneId}/wake`)).status).toBe(200);
    expect(await storedFails(r)).toBeUndefined();
    r.ackErr.fn = null;
    bot.sendState({ screenOn: true, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "locked");
    // Without the reset this would be the third try in a row, and stopped.
    await failedTry(r, name);
    expect(typed(r)).toBe(3);
    expect(await storedFails(r)).toBe(1);
  });

  it("saving the code again starts the count over", async () => {
    const { r, name } = await lockedAndroid();
    for (let i = 0; i < UNLOCK_STOP_AFTER; i++) await failedTry(r, name);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 409, "phone_locked", stoppedTrying(name));
    expect((await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "654321" })).status).toBe(204);
    expect(await storedFails(r)).toBeUndefined();
    await failedTry(r, name);
    expect(typed(r)).toBe(3);
  });

  it("the count lives in the hub's storage: one left there (as after an eviction) holds the stop on a hub that never tried", async () => {
    const { r, bot, name } = await lockedAndroid();
    await runInDurableObject(r.hub, (_h: DeviceHub, state: DurableObjectState) => {
      const row = state.storage.sql.exec<{ v: string }>("SELECT v FROM hub_state WHERE k = 'state'").toArray()[0]!;
      const s = JSON.parse(row.v) as { unlockFails?: Record<string, number> };
      s.unlockFails = { ...s.unlockFails, [r.phoneId]: UNLOCK_STOP_AFTER };
      state.storage.sql.exec("INSERT OR REPLACE INTO hub_state (k, v) VALUES ('state', ?)", JSON.stringify(s));
    });
    await expectError(await apiPost(`/api/phones/${r.phoneId}/unlock`), 409, "phone_locked", stoppedTrying(name));
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 409, "phone_locked", stoppedTrying(name));
    expect(typed(r)).toBe(0);
    // And the evidence clears it there too: the phone says unlocked.
    bot.sendState({ screenOn: true, locked: false, secure: true });
    await waitFor(async () => (await storedFails(r)) === undefined);
  });
});

describe("the stop after failures: blind paths", () => {
  it("offline iPhone, no code saved: opening the app counts as a try; after two, only the wake key; forgetting the code starts over", async () => {
    const { r, name } = await offlineIphone();
    for (let i = 0; i < UNLOCK_STOP_AFTER; i++) {
      await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline", sharePromptMissing(name));
      expect(await storedFails(r)).toBe(i + 1); // one per bring-up, though each opened the app twice
    }
    const n = ops(r).length;
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 409, "phone_locked", stoppedOpening(name));
    expect(ops(r).slice(n)).toEqual(["key:RIGHT"]);
    // Forgetting the code (nothing was saved; "" is still the owner's word) starts over: the app is opened again.
    expect((await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "" })).status).toBe(204);
    expect(await storedFails(r)).toBeUndefined();
    const m = ops(r).length;
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline");
    expect(ops(r).slice(m)).toContain("key:ENTER");
  });

  it("offline iPhone that typed its code: one try per bring-up, not two; the third bring-up types nothing and opens nothing", async () => {
    const { r, name } = await offlineIphone({ code: "1234" });
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline");
    expect(typed(r)).toBe(1);
    expect(await storedFails(r)).toBe(1);
    // Had the app-opening counted too, this bring-up would be stopped already.
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline");
    expect(typed(r)).toBe(2);
    expect(await storedFails(r)).toBe(2);
    const n = ops(r).length;
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 409, "phone_locked", stoppedTrying(name));
    expect(ops(r).slice(n)).toEqual(["key:RIGHT"]);
    expect(typed(r)).toBe(2);
  });

  it("the second try's own bring-up still opens the app (the stop is read when a bring-up starts)", async () => {
    const { r } = await offlineIphone({ code: "1234" });
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline");
    // This time the code works and the app starts sharing once opened.
    r.ackErr.fn = (c) => {
      if (c.op === "key" && c.key === "ENTER") setTimeout(() => void openPhone(r.rigId, r.phoneToken, "ios").then((s) => phoneBot(s)), 10);
      return undefined;
    };
    const res = await apiPost(`/api/phones/${r.phoneId}/wake`);
    expect(res.status, await res.clone().text()).toBe(200);
    // Coming online is the evidence: the count starts over.
    expect(await storedFails(r)).toBeUndefined();
  });

  it("evidence by coming online: the iPhone starts sharing by hand → the count starts over and the app is opened again", async () => {
    const { r, name } = await offlineIphone();
    for (let i = 0; i < UNLOCK_STOP_AFTER; i++) await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline");
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 409, "phone_locked", stoppedOpening(name));
    const bot = await openPhoneBot(r, "ios");
    expect(await storedFails(r)).toBeUndefined();
    bot.socket.ws.close();
    await waitFor(async () => !(await r.hub.status()).phone.online);
    const n = ops(r).length;
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline", sharePromptMissing(name));
    expect(ops(r).slice(n)).toContain("key:ENTER");
  });

  it("a phone with caps.wake coming online is not evidence by itself: it must say unlocked", async () => {
    const { r, bot, name } = await lockedAndroid();
    for (let i = 0; i < UNLOCK_STOP_AFTER; i++) await failedTry(r, name);
    bot.socket.ws.close();
    await waitFor(async () => !(await r.hub.status()).phone.online);
    const again = await openPhoneBot(r, "android");
    again.sendState({ screenOn: true, locked: true, secure: true });
    await waitFor(async () => (await phoneStatus(r)).screen === "locked");
    expect(await storedFails(r)).toBe(2);
    again.sendState({ screenOn: true, locked: false, secure: true });
    await waitFor(async () => (await storedFails(r)) === undefined);
  });

  it("offline Android, 4-digit code: after two tries with no socket, the wake key and the wait only, then the sentence", async () => {
    const r = await unattendedRig("android", { secrets: true });
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "1234" });
    const name = (await phoneStatus(r)).name;
    for (let i = 0; i < UNLOCK_STOP_AFTER; i++) {
      await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 503, "phone_offline", "The phone isn't connected. Open Phonepilot on it.");
    }
    expect(typed(r)).toBe(2);
    const n = ops(r).length;
    await expectError(await apiPost(`/api/phones/${r.phoneId}/wake`), 409, "phone_locked", stoppedTrying(name));
    expect(ops(r).slice(n)).toEqual(["key:RIGHT"]);
    await expectError(await apiPost(`/api/phones/${r.phoneId}/unlock`), 409, "phone_locked", stoppedTrying(name));
    expect(ops(r).slice(n)).toEqual(["key:RIGHT"]);
    // The phone's app reconnecting (no caps.wake) is the evidence: the next Unlock types again.
    const s = await openPhone(r.rigId, r.phoneToken, "android");
    phoneBot(s);
    await waitFor(async () => (await storedFails(r)) === undefined);
    s.ws.close();
    await waitFor(async () => !(await r.hub.status()).phone.online);
    expect((await apiPost(`/api/phones/${r.phoneId}/unlock`)).status).toBe(200);
    expect(typed(r)).toBe(3);
  });

  it("iPhone sharing (no state): two Unlocks with no evidence → the third fails at once, no keys", async () => {
    const r = await unattendedRig("ios", { secrets: true });
    await openPhoneBot(r, "ios");
    await put(`/api/phones/${r.phoneId}/passcode`, { passcode: "1234" });
    const name = (await phoneStatus(r)).name;
    for (let i = 0; i < UNLOCK_STOP_AFTER; i++) expect((await apiPost(`/api/phones/${r.phoneId}/unlock`)).status).toBe(200);
    const n = ops(r).length;
    await expectError(await apiPost(`/api/phones/${r.phoneId}/unlock`), 409, "phone_locked", stoppedTrying(name));
    expect(ops(r).length).toBe(n);
    // A Wake on the sharing iPhone types nothing anyway: still the wake key and the check.
    expect((await apiPost(`/api/phones/${r.phoneId}/wake`)).status).toBe(200);
    expect(ops(r).slice(n)).toEqual(["key:RIGHT"]);
  });
});
