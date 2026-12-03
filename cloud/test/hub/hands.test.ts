// iPhone "hands": the hub turns AssistiveTouch on (the owner's "Phonepilot Hands On" Shortcut, run by keys through
// Safari) before it needs the pointer, and off ("Phonepilot Hands Off") after a grace once it is done. DeviceHub.ts,
// "hands" section. Off by default (2026-12-03): these tests opt the iPhone in (PUT …/hands {auto:true}) unless they say.
import { runInDurableObject } from "cloudflare:test";
import { ApiError, type DeviceAck, PhoneSummary } from "@phonepilot/contracts";
import { commandsOf, IOS_HANDS, iosRunShortcutSequence, openAppSequence } from "@phonepilot/core";
import { describe, expect, it } from "vitest";
import { ASSISTIVE_WAIT_DETAIL, type DeviceHub } from "../../src/hub/DeviceHub.js";
import { api } from "../routes/helpers.js";
import { apiPost, app, appPost, summary, waitFor } from "../phones/helpers.js";
import { openPhone, sleep } from "./sockets.js";
import { clickerCmds, openPhoneBot, phoneBot, phoneStatus, type Rig, setHands, unattendedRig } from "./unattendedHelpers.js";

const ON = commandsOf(iosRunShortcutSequence(IOS_HANDS.on));
const OFF = commandsOf(iosRunShortcutSequence(IOS_HANDS.off));
/** The Clicker commands, as the schema fills them in (charDelayMs, mods). */
const cmds = (r: Rig) => clickerCmds(r.bridge);
const shortcutLinks = (r: Rig) => cmds(r).filter((c) => c.op === "type" && String(c.text).startsWith("shortcuts://")).map((c) => String(c.text));
const LINK_ON = "shortcuts://run-shortcut?name=Phonepilot%20Hands%20On";
const LINK_OFF = "shortcuts://run-shortcut?name=Phonepilot%20Hands%20Off";

/** Hands timings for tests: off this many ms after a run ends or the person goes quiet. */
async function fastHands(r: Rig, graceMs = 40, idleMs = 60): Promise<void> {
  await runInDurableObject(r.hub, (h: DeviceHub) => { h.handsGraceMs = graceMs; h.handsIdleMs = idleMs; });
}

async function handsOffAt(r: Rig): Promise<number | undefined> {
  return runInDurableObject(r.hub, (h: DeviceHub) =>
    (h as unknown as { state(): { handsOffAt: Record<string, number> } }).state().handsOffAt[r.phoneId]);
}

/** Runs the DO's alarm handler now (runDurableObjectAlarm would also delete the alarm it sets again). */
async function alarm(r: Rig): Promise<void> {
  await runInDurableObject(r.hub, (h: DeviceHub) => h.alarm());
}

/**
 * Runs the alarm once the pending hands off is due, and waits for whatever it started (the DO's own alarm may fire at
 * the same time and be the one that runs it).
 */
async function alarmWhenDue(r: Rig): Promise<void> {
  const at = await handsOffAt(r);
  if (at !== undefined) await sleep(Math.max(0, at - Date.now() + 5));
  await alarm(r);
  await waitFor(() => runInDurableObject(r.hub, (h: DeviceHub) => (h as unknown as { op: unknown }).op === null));
}

/** The owner lets the hub switch this iPhone's AssistiveTouch (off by default). */
async function optIn(r: Rig): Promise<void> {
  const res = await api(`/api/phones/${r.phoneId}/hands`, { method: "PUT", body: JSON.stringify({ auto: true }) });
  expect(res.status, await res.clone().text()).toBe(200);
}

/**
 * An iPhone sharing its screen on a hub whose Clicker serves it; hands as given, switched by the hub unless `auto` is
 * false. Logs Clicker commands and frame requests in order.
 */
async function iphone(hands: "on" | "off" | "unknown", auto = true) {
  const r = await unattendedRig("ios", { hands });
  if (auto) await optIn(r);
  const bot = await openPhoneBot(r, "ios");
  const log: string[] = [];
  r.bridge.ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data)) as { t: string; cmd?: { op: string } };
    if (m.t === "cmd" && !["select_phone", "ui", "set_mode"].includes(m.cmd!.op)) log.push(`cmd:${m.cmd!.op}`);
  });
  bot.socket.ws.addEventListener("message", (e) => {
    if ((JSON.parse(String(e.data)) as { t: string }).t === "frame_req") log.push("frame_req");
  });
  return { r, bot, log };
}

describe("hands on", () => {
  it("an AI run on an iPhone runs Hands On once, before its first frame is served; ends on the home screen", async () => {
    const { r, log } = await iphone("unknown");
    expect((await phoneStatus(r)).hands).toBe("unknown");
    const runId = `run_h_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    await r.hub.getFrame({ settleMs: 0, runId });
    expect(cmds(r)).toEqual(ON.map((c) => expect.objectContaining(c)));
    expect(shortcutLinks(r)).toEqual([LINK_ON]);
    // The frame was asked for only after the last key of the sequence (its home key, then ESC, ESC).
    expect(log.indexOf("frame_req")).toBe(ON.length);
    expect(await phoneStatus(r)).toMatchObject({ hands: "on", handsAuto: true });
    expect((await summary(r.phoneId)).hands).toEqual({ auto: true, state: "on" });
    // Later requests of the run don't run it again.
    await r.hub.getFrame({ settleMs: 0, runId });
    await r.hub.sendCommand({ cmd: { op: "tap", x: 0.5, y: 0.5 }, runId });
    expect(shortcutLinks(r)).toEqual([LINK_ON]);
  });

  it("a routine's first command waits for it too (in order: the whole sequence, then the command)", async () => {
    const { r } = await iphone("off");
    const runId = `run_rc_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    const ack = await r.hub.sendCommand({ cmd: { op: "tap", x: 0.3, y: 0.3 }, runId });
    expect(ack.ok).toBe(true);
    expect(cmds(r)).toEqual([...ON.map((c) => expect.objectContaining(c)), expect.objectContaining({ op: "tap", x: 0.3, y: 0.3 })]);
  });

  it("already on: nothing runs", async () => {
    const { r } = await iphone("on");
    const runId = `run_on_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    await r.hub.getFrame({ settleMs: 0, runId });
    expect(cmds(r)).toEqual([]);
  });

  it("an Android phone never gets it, and has no hands in its status or summary", async () => {
    const r = await unattendedRig("android");
    await fastHands(r);
    await openPhoneBot(r, "android");
    const runId = `run_a_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    await r.hub.getFrame({ settleMs: 0, runId });
    await r.hub.releaseRun(runId);
    await r.hub.personCommand({ cmd: { op: "tap", x: 0.5, y: 0.5 } });
    await sleep(120);
    await alarm(r);
    expect(shortcutLinks(r)).toEqual([]);
    expect(cmds(r)).toEqual([expect.objectContaining({ op: "tap" })]);
    const st = await phoneStatus(r);
    expect(st.hands).toBeUndefined();
    expect(st.handsAuto).toBeUndefined();
    expect((await summary(r.phoneId)).hands).toBeNull();
  });

  it("off by default: a new iPhone's run and taps never run the Shortcuts", async () => {
    const { r } = await iphone("unknown", false);
    expect(await phoneStatus(r)).toMatchObject({ handsAuto: false });
    expect((await summary(r.phoneId)).hands).toEqual({ auto: false, state: "unknown" });
    const runId = `run_def_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    await r.hub.getFrame({ settleMs: 0, runId });
    await r.hub.releaseRun(runId);
    expect(await r.hub.personCommand({ cmd: { op: "tap", x: 0.5, y: 0.5 } })).toMatchObject({ ok: true });
    expect(shortcutLinks(r)).toEqual([]);
  });

  it("the owner's opt-out (PUT …/hands {auto:false}) stops it; Android refuses the setting", async () => {
    const { r } = await iphone("unknown");
    const res = await api(`/api/phones/${r.phoneId}/hands`, { method: "PUT", body: JSON.stringify({ auto: false }) });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(PhoneSummary.parse(await res.json()).hands).toEqual({ auto: false, state: "unknown" });
    expect(await phoneStatus(r)).toMatchObject({ handsAuto: false });
    const runId = `run_opt_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    await r.hub.getFrame({ settleMs: 0, runId });
    expect(await r.hub.personCommand({ cmd: { op: "tap", x: 0.5, y: 0.5 } })).toMatchObject({ ok: true });
    expect(shortcutLinks(r)).toEqual([]);
    // Back on: the next run turns hands on.
    expect((await api(`/api/phones/${r.phoneId}/hands`, { method: "PUT", body: JSON.stringify({ auto: true }) })).status).toBe(200);
    await r.hub.releaseRun(runId);
    const next = `run_opt2_${r.rigId}`;
    expect(await r.hub.claimRun(next)).toBe(true);
    await r.hub.getFrame({ settleMs: 0, runId: next });
    expect(shortcutLinks(r)).toEqual([LINK_ON]);

    const android = await unattendedRig("android");
    const refused = await api(`/api/phones/${android.phoneId}/hands`, { method: "PUT", body: JSON.stringify({ auto: false }) });
    expect(refused.status).toBe(422);
    expect(ApiError.parse(await refused.json()).error).toBe("unsupported_on_platform");
  });

  it("Keyboard not connected to the phone: not tried, state left as it was; the frame is still served", async () => {
    const { r } = await iphone("unknown");
    r.bridge.send({ t: "evt", kind: "ble_disconnected" });
    await waitFor(async () => (await phoneStatus(r)).clickerConnected === false);
    const runId = `run_ble_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    const f = await r.hub.getFrame({ settleMs: 0, runId });
    expect(f.w).toBe(720);
    expect(cmds(r)).toEqual([]);
    expect((await phoneStatus(r)).hands).toBe("unknown");
  });

  it("an iPhone whose screen doesn't reach the hub (maybe locked) is never sent it; the run's next request after it comes online is", async () => {
    const r = await unattendedRig("ios", { hands: "unknown" });
    await optIn(r);
    const runId = `run_off_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    // A command sent blind to an offline iPhone: no Safari keys on what may be a passcode prompt.
    await r.hub.sendCommand({ cmd: { op: "key", key: "a", mods: [] }, runId });
    expect(shortcutLinks(r)).toEqual([]);
    await openPhoneBot(r, "ios");
    await r.hub.getFrame({ settleMs: 0, runId });
    expect(shortcutLinks(r)).toEqual([LINK_ON]);
  });

  it("remote control: the person's first pointer command runs Hands On and is not sent (busy ack); the next one is", async () => {
    const { r } = await iphone("off");
    // Keys work without AssistiveTouch: no Shortcut for them.
    expect(await r.hub.personCommand({ cmd: { op: "key", key: "a", mods: [] } })).toMatchObject({ ok: true });
    expect(shortcutLinks(r)).toEqual([]);
    const res = await apiPost(`/api/phones/${r.phoneId}/command`, { cmd: { op: "tap", x: 0.4, y: 0.6 } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json() as DeviceAck).toMatchObject({ ok: false, err: "busy" });
    expect(shortcutLinks(r)).toEqual([LINK_ON]);
    expect(cmds(r).some((c) => c.op === "tap")).toBe(false);
    expect((await phoneStatus(r)).hands).toBe("on");
    expect(await r.hub.personCommand({ cmd: { op: "tap", x: 0.4, y: 0.6 } })).toMatchObject({ ok: true });
    expect(cmds(r).at(-1)).toMatchObject({ op: "tap", x: 0.4, y: 0.6 });
    expect(shortcutLinks(r)).toEqual([LINK_ON]);
  });

  it("Teach (learn-share without a point) turns hands on before its taps, and schedules the off like remote control", async () => {
    const { r } = await iphone("off");
    await fastHands(r, 1_000, 1_000);
    const res = await apiPost(`/api/phones/${r.phoneId}/learn-share`);
    // The fake iPhone shows no "Stop sharing": Teach fails after opening PhoneBridge, but hands went on first.
    expect(res.status).toBe(404);
    expect(cmds(r).filter((c) => c.op === "type").map((c) => String(c.text))).toEqual(["Safari", LINK_ON, "Phonepilot"]);
    expect((await phoneStatus(r)).hands).toBe("on");
    expect(await handsOffAt(r)).toBeGreaterThan(Date.now() + 1_000);
  });

  it("remote control during a task never starts it (the AI may be looking at the screen)", async () => {
    const { r } = await iphone("unknown");
    expect(await r.hub.claimRun(`run_t_${r.rigId}`)).toBe(true);
    expect(await r.hub.personCommand({ cmd: { op: "tap", x: 0.4, y: 0.6 } })).toMatchObject({ ok: true });
    expect(shortcutLinks(r)).toEqual([]);
  });

  it("setup: the attach sheet waiting for AssistiveTouch gets Hands On, then Phonepilot again; the landed test tap marks it on", async () => {
    const { r } = await iphone("on");
    // The hub's memory says on, but the app says it is off (the owner turned it off by hand): it runs anyway.
    const res = await appPost("/app/setup-progress", r.phoneToken, { step: "test_tap", state: "active", detail: ASSISTIVE_WAIT_DETAIL });
    expect(res.status).toBe(204);
    await waitFor(() => cmds(r).length === ON.length + commandsOf(openAppSequence()).length);
    expect(cmds(r)).toEqual([...ON, ...commandsOf(openAppSequence())].map((c) => expect.objectContaining(c)));
    // Its test tap (the app saw AssistiveTouch on) is sent as it is, with no Shortcut before it.
    const tap = await app("/app/test-tap", r.phoneToken, { method: "POST", body: JSON.stringify({ x: 0.5, y: 0.5 }) });
    expect(tap.status, await tap.clone().text()).toBe(200);
    expect(cmds(r).at(-1)).toMatchObject({ op: "tap", x: 0.5, y: 0.5 });
    expect(shortcutLinks(r)).toEqual([LINK_ON]);

    // Other test_tap reports start nothing; done says the tap landed: hands on.
    await setHands(r.hub, r.phoneId, "unknown");
    expect((await appPost("/app/setup-progress", r.phoneToken, { step: "test_tap", state: "active" })).status).toBe(204);
    expect((await appPost("/app/setup-progress", r.phoneToken, { step: "test_tap", state: "done", detail: "Tapped" })).status).toBe(204);
    await waitFor(async () => (await phoneStatus(r)).hands === "on");
    expect(shortcutLinks(r)).toEqual([LINK_ON]);
  });

  it("a bring-up of an offline iPhone with hands not on: Hands On after the app said shown, then opens the app again and taps", async () => {
    const r = await unattendedRig("ios", { hands: "unknown" });
    await optIn(r);
    await api(`/api/phones/${r.phoneId}/learn-share`, { method: "POST", body: JSON.stringify({ x: 0.5, y: 0.86 }) });
    // The fake iPhone: PhoneBridge reports its sheet when Spotlight opened it (ENTER after typing "Phonepilot"); the tap
    // on the point starts sharing.
    let lastTyped = "";
    r.ackErr.fn = (c) => {
      if (c.op === "type") lastTyped = String(c.text);
      if (c.op === "key" && c.key === "ENTER" && lastTyped === "Phonepilot") {
        setTimeout(() => void appPost("/app/share-prompt", r.phoneToken, { state: "shown" }), 10);
      }
      if (c.op === "tap" && c.x === 0.5 && c.y === 0.86) setTimeout(() => void openPhone(r.rigId, r.phoneToken, "ios").then((s) => phoneBot(s)), 10);
      return undefined;
    };
    const res = await apiPost(`/api/phones/${r.phoneId}/wake`, { unlock: false });
    expect(res.status, await res.clone().text()).toBe(200);
    const all = cmds(r);
    const typed = all.filter((c) => c.op === "type").map((c) => String(c.text));
    expect(typed).toEqual(["Phonepilot", "Safari", LINK_ON, "Phonepilot"]);
    // The tap comes after the Shortcut and the second opening.
    const tapAt = all.findIndex((c) => c.op === "tap");
    expect(tapAt).toBeGreaterThan(all.findIndex((c) => c.op === "type" && c.text === LINK_ON));
    expect((await phoneStatus(r)).hands).toBe("on");
  });
});

describe("hands off", () => {
  it("a run's end: Hands Off after the grace (the alarm), then home; state off", async () => {
    const { r } = await iphone("unknown");
    await fastHands(r);
    const runId = `run_end_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    await r.hub.getFrame({ settleMs: 0, runId });
    const before = Date.now();
    await r.hub.releaseRun(runId);
    const at = await handsOffAt(r);
    expect(at).toBeGreaterThanOrEqual(before + 40);
    // Not before it is due.
    await alarm(r);
    expect(shortcutLinks(r)).toEqual([LINK_ON]);
    await alarmWhenDue(r);
    expect(shortcutLinks(r)).toEqual([LINK_ON, LINK_OFF]);
    expect(cmds(r).slice(-OFF.length)).toEqual(OFF.map((c) => expect.objectContaining(c)));
    expect(await phoneStatus(r)).toMatchObject({ hands: "off" });
    expect(await handsOffAt(r)).toBeUndefined();
  });

  it("a new run before the grace is over cancels it, and finds hands still on", async () => {
    const { r } = await iphone("unknown");
    await fastHands(r);
    const first = `run_1_${r.rigId}`;
    expect(await r.hub.claimRun(first)).toBe(true);
    await r.hub.getFrame({ settleMs: 0, runId: first });
    await r.hub.releaseRun(first);
    expect(await handsOffAt(r)).toBeDefined();
    const second = `run_2_${r.rigId}`;
    expect(await r.hub.claimRun(second)).toBe(true);
    expect(await handsOffAt(r)).toBeUndefined();
    await sleep(60);
    await alarm(r);
    await r.hub.getFrame({ settleMs: 0, runId: second });
    expect(shortcutLinks(r)).toEqual([LINK_ON]);
    expect((await phoneStatus(r)).hands).toBe("on");
  });

  it("a due off while a run holds the hub is dropped (that run's end schedules it again)", async () => {
    const { r } = await iphone("on");
    await fastHands(r);
    await r.hub.personCommand({ cmd: { op: "key", key: "a", mods: [] } });
    expect(await r.hub.claimRun(`run_h_${r.rigId}`)).toBe(true);
    // claimRun dropped the person's pending off; a late one (set by hand) is dropped by the alarm too.
    expect(await handsOffAt(r)).toBeUndefined();
    await r.hub.personCommand({ cmd: { op: "key", key: "b", mods: [] } });
    await sleep(200);
    await alarmWhenDue(r);
    expect(shortcutLinks(r)).toEqual([]);
    expect(await handsOffAt(r)).toBeUndefined();
  });

  it("remote control: off once the person has been quiet for the idle time plus the grace", async () => {
    const { r } = await iphone("off");
    await fastHands(r, 30, 80);
    expect((await r.hub.personCommand({ cmd: { op: "tap", x: 0.5, y: 0.5 } })).ok).toBe(false);
    const t0 = Date.now();
    expect((await r.hub.personCommand({ cmd: { op: "tap", x: 0.5, y: 0.5 } })).ok).toBe(true);
    expect(await handsOffAt(r)).toBeGreaterThanOrEqual(t0 + 110);
    await alarmWhenDue(r);
    expect(shortcutLinks(r)).toEqual([LINK_ON, LINK_OFF]);
    expect((await phoneStatus(r)).hands).toBe("off");
  });

  it("Keyboard not connected when it is due: not tried, hands stay on", async () => {
    const { r } = await iphone("unknown");
    await fastHands(r);
    const runId = `run_k_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    await r.hub.getFrame({ settleMs: 0, runId });
    await r.hub.releaseRun(runId);
    r.bridge.send({ t: "evt", kind: "ble_disconnected" });
    await waitFor(async () => (await phoneStatus(r)).clickerConnected === false);
    await alarmWhenDue(r);
    expect(shortcutLinks(r)).toEqual([LINK_ON]);
    expect((await phoneStatus(r)).hands).toBe("on");
    expect(await handsOffAt(r)).toBeUndefined();
  });

  it("after Stop (paused), a due off is dropped: nothing is typed after Stop", async () => {
    const { r } = await iphone("unknown");
    await fastHands(r);
    const runId = `run_s_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    await r.hub.getFrame({ settleMs: 0, runId });
    await r.hub.stop();
    await r.hub.releaseRun(runId);
    await alarmWhenDue(r);
    expect(shortcutLinks(r)).toEqual([LINK_ON]);
    expect(await handsOffAt(r)).toBeUndefined();
  });

  it("opted out: no off is scheduled at a run's end", async () => {
    const { r } = await iphone("on");
    await fastHands(r);
    expect((await api(`/api/phones/${r.phoneId}/hands`, { method: "PUT", body: JSON.stringify({ auto: false }) })).status).toBe(200);
    const runId = `run_oo_${r.rigId}`;
    expect(await r.hub.claimRun(runId)).toBe(true);
    await r.hub.releaseRun(runId);
    expect(await handsOffAt(r)).toBeUndefined();
    await sleep(60);
    await alarm(r);
    expect(shortcutLinks(r)).toEqual([]);
  });
});
