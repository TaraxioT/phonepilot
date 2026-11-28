// Unattended tests: a Clicker hub with one phone (legacy createRig), fast timings, a fake Clicker that acks everything
// and a fake phone that answers frame_req / wake_req as told.
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { type Platform, RigStatus } from "@phonepilot/contracts";
import { BRING_UP_TIMING } from "@phonepilot/core";
import { hubFor } from "../../src/hub/client.js";
import type { DeviceHub } from "../../src/hub/DeviceHub.js";
import { encodeBase64 } from "../../src/hub/frames.js";
import { waitFor } from "../phones/helpers.js";
import { createRig } from "../routes/helpers.js";
import { openBridge, openPhone, type TestSocket } from "./sockets.js";

export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 0xff, 0xd9]);
export type Ocr = { text: string; x: number; y: number; w: number; h: number; conf: number }[];

/** The Clicker commands a test cares about (the hub's own select_phone / ui / set_mode sync left out). */
export function clickerCmds(bridge: TestSocket): Record<string, unknown>[] {
  return bridge.all<{ cmd: Record<string, unknown> }>((m) => m.t === "cmd").map((m) => m.cmd)
    .filter((c) => !["select_phone", "ui", "set_mode"].includes(c.op as string));
}

export interface PhoneBot {
  socket: TestSocket;
  /** OCR boxes for the next frames (default none). */
  ocr: () => Ocr;
  /** What a wake_req does; default: answers with the current state. */
  onWake: ((id: string) => void) | null;
  /** Leave frame_req unanswered. */
  silent: boolean;
  state: { screenOn: boolean; locked: boolean; secure?: boolean } | null;
  sendState(s: { screenOn: boolean; locked: boolean; secure?: boolean }): void;
}

/** Answers frame_req (JPEG + this.ocr()) and wake_req (with this.state) on `socket`. */
export function phoneBot(socket: TestSocket): PhoneBot {
  const bot: PhoneBot = {
    socket, ocr: () => [], onWake: null, silent: false, state: null,
    sendState(s) {
      bot.state = s;
      socket.send({ t: "state", ...s });
    },
  };
  socket.ws.addEventListener("message", (e) => {
    let m: { t?: string; id?: string };
    try { m = JSON.parse(String(e.data)) as typeof m; } catch { return; }
    if (m.t === "frame_req" && !bot.silent) {
      socket.send({ t: "frame", id: m.id, ts: Date.now(), w: 720, h: 1560, jpegB64: encodeBase64(JPEG), ocr: bot.ocr() });
    }
    if (m.t === "wake_req") {
      if (bot.onWake) bot.onWake(m.id!);
      else socket.send({ t: "wake", id: m.id, ok: true, screenOn: bot.state?.screenOn ?? true, locked: bot.state?.locked ?? false });
    }
  });
  return bot;
}

export interface Rig {
  rigId: string;
  phoneId: string;
  phoneToken: string;
  bridgeToken: string;
  hub: DurableObjectStub<DeviceHub>;
  bridge: TestSocket;
  /** Acks refused this way (default: every command ok). */
  ackErr: { fn: ((cmd: Record<string, unknown>) => string | undefined) | null };
  /** Acks sent this many ms late (default: at once). */
  ackDelay: { fn: ((cmd: Record<string, unknown>) => number) | null };
}

/**
 * A Clicker hub serving one phone of `platform`, its Clicker online and connected (fw, secrets as given), fast timings.
 * No phone socket yet (openPhoneBot adds one). An iPhone's hands (AssistiveTouch) start "on" as the hub knows them, so
 * tests about other things see no hands Shortcut; hands tests pass "unknown" or "off" (hands.test.ts).
 */
export async function unattendedRig(platform: Platform, opts: { fw?: string; secrets?: boolean; hands?: "on" | "off" | "unknown" } = {}): Promise<Rig> {
  const rig = await createRig(platform, `${platform === "ios" ? "iPhone" : "Pixel"} ${Math.floor(Math.random() * 1e6)}`);
  const phoneId = `ph_${rig.rigId}`;
  const hub = hubFor(env, rig.rigId);
  await runInDurableObject(hub, (h: DeviceHub) => {
    h.sequenceScale = 0;
    h.liveFrameMs = 400;
    h.frameBaseMs = 600;
    h.bringUpTiming = { ...BRING_UP_TIMING, wakeReplyMs: 300, screenOnMs: 200, unlockedMs: 300, sharePromptMs: 300, sheetSettleMs: 50, iosUnlockSettleMs: 50,
      shareHelloMs: 600, androidSocketMs: 400, sheetOpenMs: 0, appOpenMs: 0 };
  });
  if (platform === "ios") await setHands(hubFor(env, rig.rigId), phoneId, opts.hands ?? "on");
  const ackErr: Rig["ackErr"] = { fn: null };
  const ackDelay: Rig["ackDelay"] = { fn: null };
  const bridge = await openBridge(rig.rigId, rig.bridgeToken, { fw: opts.fw ?? "0.3.5", mode: platform === "ios" ? "abs_mouse" : "touch",
    ...(opts.secrets ? { secrets: [phoneId] } : {}) });
  bridge.ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data)) as { t: string; id: string; cmd: Record<string, unknown> };
    if (m.t !== "cmd") return;
    const code = ackErr.fn?.(m.cmd);
    const ack = code ? { t: "ack", id: m.id, ok: false, err: code, durMs: 1 } : { t: "ack", id: m.id, ok: true, durMs: 1 };
    const delay = ackDelay.fn?.(m.cmd) ?? 0;
    if (delay > 0) setTimeout(() => { try { bridge.send(ack); } catch { /* closed */ } }, delay);
    else bridge.send(ack);
  });
  await waitFor(async () => (await hub.status()).phones?.find((p) => p.id === phoneId)?.clickerConnected === true);
  return { rigId: rig.rigId, phoneId, phoneToken: rig.phoneToken, bridgeToken: rig.bridgeToken, hub, bridge, ackErr, ackDelay };
}

/** Opens the phone's socket with its hello (caps.wake for Android unless `wake` false) and waits until the hub has it. */
export async function openPhoneBot(r: Rig, platform: Platform, opts: { wake?: boolean; events?: boolean } = {}): Promise<PhoneBot> {
  const caps: Record<string, boolean> = {};
  if (platform === "android" && opts.wake !== false) caps.wake = true;
  if (opts.events) caps.events = true;
  const socket = await openPhone(r.rigId, r.phoneToken, platform, caps);
  const bot = phoneBot(socket);
  await waitFor(async () => (await r.hub.status()).phone.online && (await r.hub.status()).phone.platform === platform);
  return bot;
}

/** Sets what the hub knows of an iPhone's hands (AssistiveTouch), as if it had left them so. */
export async function setHands(hub: DurableObjectStub<DeviceHub>, phoneId: string, hands: "on" | "off" | "unknown"): Promise<void> {
  await runInDurableObject(hub, (h: DeviceHub) => {
    (h as unknown as { update(fn: (s: { hands: Record<string, string> }) => void, notify?: boolean): void }).update((s) => {
      if (hands === "unknown") delete s.hands[phoneId];
      else s.hands[phoneId] = hands;
    }, false);
  });
}

export async function phoneStatus(r: Rig): Promise<NonNullable<RigStatus["phones"]>[number]> {
  return (await r.hub.status()).phones!.find((p) => p.id === r.phoneId)!;
}
