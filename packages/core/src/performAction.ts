import {
  Action, type ActionError, type DeviceCommandInput, type Frame, type HubClient, type Platform, type PointerMode, SYSTEM_KEYS, TYPE_CHUNK_MAX,
  hubErrorCode,
} from "@esp-auto/contracts";
import { boxCenter, findText } from "./findText.js";
import { renderParams } from "./renderParams.js";

export interface ActionEnv {
  hub: HubClient;
  platform: Platform;
  /** Callers fill this from RigStatus.bridge.mode. */
  pointerMode: PointerMode;
  params?: Record<string, string>;
  runId?: string;
  sleep(ms: number): Promise<void>;
  lastFrame?: Frame;
}

/** `frame` is the latest frame performAction looked at (tap_text, expect); it may predate the action. */
export type ActionResult =
  | { ok: true; frame?: Frame }
  | { ok: false; error: ActionError; detail: string; frame?: Frame };

/** Interval between expect polls. */
export const EXPECT_POLL_MS = 700;
const SPOTLIGHT_OPEN_MS = 500;
const ANDROID_SEARCH_OPEN_MS = 700;
const BEFORE_ENTER_MS = 700;

/** Characters the bridge can type over HID: US-ASCII 0x20–0x7E plus \n. */
const HID_TYPABLE = /^[\x20-\x7E\n]*$/;

class Fail extends Error {
  constructor(readonly error: ActionError, readonly detail: string, readonly frame?: Frame) {
    super(`${error}: ${detail}`);
  }
}

function mapHubError(e: unknown): Fail {
  if (e instanceof Fail) return e;
  const code = hubErrorCode(e);
  const detail = e instanceof Error ? e.message : String(e);
  if (code === "bridge_offline" || code === "phone_offline" || code === "paused") return new Fail(code, detail);
  return new Fail("bridge_error", detail);
}

async function send(env: ActionEnv, cmd: DeviceCommandInput): Promise<void> {
  const ack = await env.hub.sendCommand({ cmd, ...(env.runId !== undefined ? { runId: env.runId } : {}) });
  if (!ack.ok) {
    const err = ack.err ?? "internal";
    throw new Fail(err === "paused" ? "paused" : "bridge_error", `${cmd.op} ack failed: ${err}`);
  }
}

async function frame(env: ActionEnv): Promise<Frame> {
  return env.hub.getFrame({ ocr: true, ...(env.runId !== undefined ? { runId: env.runId } : {}) });
}

function assertPortrait(f: Frame | undefined): void {
  if (f && f.w > f.h) throw new Fail("landscape_unsupported", `frame is ${f.w}x${f.h}`, f);
}

function assertTypable(env: ActionEnv, text: string): void {
  if (env.platform === "ios" && !HID_TYPABLE.test(text)) throw new Fail("non_ascii_text", "iOS can only type US-ASCII over HID in v1");
}

async function typeText(env: ActionEnv, text: string): Promise<void> {
  if (!HID_TYPABLE.test(text)) {
    assertTypable(env, text);
    await env.hub.setClipboard(text);
    await send(env, { op: "key", key: "v", mods: ["CTRL"] });
    return;
  }
  for (let i = 0; i < text.length; i += TYPE_CHUNK_MAX) {
    await send(env, { op: "type", text: text.slice(i, i + TYPE_CHUNK_MAX) });
  }
}

async function launchBySearch(env: ActionEnv, name: string): Promise<void> {
  assertTypable(env, name);
  const searchCmds = SYSTEM_KEYS[env.platform].search ?? [];
  for (const c of searchCmds) await send(env, c);
  await env.sleep(env.platform === "ios" ? SPOTLIGHT_OPEN_MS : ANDROID_SEARCH_OPEN_MS);
  await typeText(env, name);
  await env.sleep(BEFORE_ENTER_MS);
  await send(env, { op: "key", key: "ENTER", mods: [] });
}

async function expectText(env: ActionEnv, text: string, timeoutMs: number, absent: boolean): Promise<Frame> {
  const start = Date.now();
  let slept = 0;
  for (;;) {
    const f = await frame(env);
    const present = findText(f.ocr, text) !== null;
    if (present !== absent) return f;
    // Fake sleeps advance `slept`; real ones also advance the wall clock, which includes frame latency.
    const elapsed = Math.max(slept, Date.now() - start);
    if (elapsed >= timeoutMs) {
      throw new Fail("expect_timeout", `"${text}" still ${absent ? "present" : "absent"} after ${timeoutMs} ms`, f);
    }
    const wait = Math.min(EXPECT_POLL_MS, timeoutMs - elapsed);
    await env.sleep(wait);
    slept += wait;
  }
}

async function run(a: Action, env: ActionEnv): Promise<Frame | undefined> {
  switch (a.op) {
    case "tap":
      assertPortrait(env.lastFrame);
      await send(env, { op: "tap", x: a.x, y: a.y });
      return;
    case "long_press":
      assertPortrait(env.lastFrame);
      await send(env, { op: "long_press", x: a.x, y: a.y, holdMs: a.holdMs });
      return;
    case "swipe":
      assertPortrait(env.lastFrame);
      if (env.platform === "ios" && env.pointerMode === "rel_mouse") {
        throw new Fail("unsupported_on_platform", "iOS turns relative-mouse drags into taps; swipe needs abs_mouse");
      }
      await send(env, { op: "swipe", x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2, durationMs: a.durationMs });
      return;
    case "tap_text": {
      const text = a.text;
      const f = await frame(env);
      assertPortrait(f);
      const b = findText(f.ocr, text, a.occurrence);
      if (!b) throw new Fail("text_not_found", `"${text}" (occurrence ${a.occurrence}) not on screen`, f);
      const c = boxCenter(b);
      await send(env, { op: "tap", x: c.x, y: c.y });
      return f;
    }
    case "type": {
      await typeText(env, a.text);
      return;
    }
    case "key":
      await send(env, { op: "key", key: a.key, mods: a.mods });
      return;
    case "system": {
      const cmds = SYSTEM_KEYS[env.platform][a.action];
      if (!cmds) throw new Fail("unsupported_on_platform", `system ${a.action} has no ${env.platform} mapping`);
      for (const c of cmds) await send(env, c);
      return;
    }
    case "run_shortcut":
      if (env.platform !== "ios") throw new Fail("unsupported_on_platform", "run_shortcut is iOS only");
      await launchBySearch(env, a.name);
      return;
    case "open_app":
      await launchBySearch(env, a.name);
      return;
    case "expect":
      return expectText(env, a.text, a.timeoutMs, a.absent);
    case "wait":
      await env.sleep(a.ms);
      return;
  }
}

function renderAction(a: Action, params: Record<string, string>): Action {
  switch (a.op) {
    case "type": case "tap_text": case "expect":
      return { ...a, text: renderParams(a.text, params) };
    case "run_shortcut": case "open_app":
      return { ...a, name: renderParams(a.name, params) };
    default:
      return a;
  }
}

/**
 * Executes one Action against a rig. Hub failures become ActionErrors (bridge_offline, phone_offline and paused keep
 * their code; everything else is bridge_error). Throws only for caller bugs: an invalid action or an unknown {{param}}.
 */
export async function performAction(action: Action, env: ActionEnv): Promise<ActionResult> {
  // Render up front so an unknown param throws before anything reaches the phone.
  const a = renderAction(Action.parse(action), env.params ?? {});
  try {
    const frame = await run(a, env);
    return frame ? { ok: true, frame } : { ok: true };
  } catch (e) {
    const f = mapHubError(e);
    return { ok: false, error: f.error, detail: f.detail, ...(f.frame ? { frame: f.frame } : {}) };
  }
}
