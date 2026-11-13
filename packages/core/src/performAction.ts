import {
  Action, type ActionError, type DeviceCommandInput, type Frame, type HubClient, type Platform, type PointerMode, SYSTEM_KEYS,
  TYPE_CHUNK_MAX,
  hubErrorCode,
} from "@esp-auto/contracts";
import { findOnFrame, type TextMatch } from "./findText.js";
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
const BEFORE_ENTER_MS = 700;

/**
 * Android open_app (spike S5): launchers have no search key, so HOME, swipe up to the app drawer, tap its search box,
 * type the name and tap the result (ENTER only closes the keyboard).
 */
const DRAWER_SWIPE = { op: "swipe", x1: 0.5, y1: 0.7, x2: 0.5, y2: 0.35, durationMs: 250 } as const;
const DRAWER_SEARCH_LABEL = "Search apps";
const HOME_SETTLE_MS = 800;
const DRAWER_OPEN_MS = 700;
const KEYBOARD_OPEN_MS = 500;
const DRAWER_TIMEOUT_MS = 3000;
const RESULTS_TIMEOUT_MS = 3000;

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
  return env.hub.getFrame({ ocr: true, a11y: true, ...(env.runId !== undefined ? { runId: env.runId } : {}) });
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

/**
 * Fetches OCR frames every EXPECT_POLL_MS until `done(frame)` is true or `timeoutMs` has passed. Returns the last frame
 * and whether `done` held for it. Elapsed time is max(virtual sleep total, wall clock).
 */
async function pollFrames(env: ActionEnv, timeoutMs: number, done: (f: Frame) => boolean): Promise<{ f: Frame; hit: boolean }> {
  const start = Date.now();
  let slept = 0;
  for (;;) {
    const f = await frame(env);
    if (done(f)) return { f, hit: true };
    // Fake sleeps advance `slept`; real ones also advance the wall clock, which includes frame latency.
    const elapsed = Math.max(slept, Date.now() - start);
    if (elapsed >= timeoutMs) return { f, hit: false };
    const wait = Math.min(EXPECT_POLL_MS, timeoutMs - elapsed);
    await env.sleep(wait);
    slept += wait;
  }
}

/** Polls until `pick` finds a match (OCR or accessibility node), then taps its centre. Portrait only. */
async function waitAndTap(env: ActionEnv, timeoutMs: number, pick: (f: Frame) => TextMatch | null, missing: string): Promise<TextMatch> {
  let m: TextMatch | null = null;
  const { f, hit } = await pollFrames(env, timeoutMs, (fr) => (m = pick(fr)) !== null);
  const found = m as TextMatch | null;
  if (!hit || !found) throw new Fail("text_not_found", `${missing} after ${timeoutMs} ms`, f);
  assertPortrait(f);
  await send(env, { op: "tap", x: found.cx, y: found.cy });
  return found;
}

/** iOS: Spotlight (GUI+SPACE), type the name, ENTER. */
async function launchBySpotlight(env: ActionEnv, name: string): Promise<void> {
  assertTypable(env, name);
  for (const c of SYSTEM_KEYS.ios.search ?? []) await send(env, c);
  await env.sleep(SPOTLIGHT_OPEN_MS);
  await typeText(env, name);
  await env.sleep(BEFORE_ENTER_MS);
  await send(env, { op: "key", key: "ENTER", mods: [] });
}

/** Android: HOME, swipe up to the app drawer, tap "Search apps", type the name, tap the result below the search box. */
async function launchFromDrawer(env: ActionEnv, name: string): Promise<void> {
  for (const c of SYSTEM_KEYS.android.home ?? []) await send(env, c);
  await env.sleep(HOME_SETTLE_MS);
  await send(env, DRAWER_SWIPE);
  await env.sleep(DRAWER_OPEN_MS);
  const searchBox = await waitAndTap(env, DRAWER_TIMEOUT_MS, (f) => findOnFrame(f, DRAWER_SEARCH_LABEL),
    `"${DRAWER_SEARCH_LABEL}" not on screen after opening the app drawer`);
  await env.sleep(KEYBOARD_OPEN_MS);
  await typeText(env, name);
  // The query is echoed inside the search box; only boxes below it are results.
  const below = searchBox.y + searchBox.h;
  await waitAndTap(env, RESULTS_TIMEOUT_MS, (f) => findOnFrame(f, name, { where: (b) => b.y >= below }),
    `app "${name}" not in the app drawer search results`);
}

async function expectText(env: ActionEnv, text: string, timeoutMs: number, absent: boolean): Promise<Frame> {
  const { f, hit } = await pollFrames(env, timeoutMs, (fr) => (findOnFrame(fr, text) !== null) !== absent);
  if (!hit) throw new Fail("expect_timeout", `"${text}" still ${absent ? "present" : "absent"} after ${timeoutMs} ms`, f);
  return f;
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
      const m = findOnFrame(f, text, { occurrence: a.occurrence });
      if (!m) throw new Fail("text_not_found", `"${text}" (occurrence ${a.occurrence}) not on screen${f.hidden ? " or in the accessibility tree" : ""}`, f);
      await send(env, { op: "tap", x: m.cx, y: m.cy });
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
      await launchBySpotlight(env, a.name);
      return;
    case "open_app":
      if (env.platform === "ios") await launchBySpotlight(env, a.name);
      else await launchFromDrawer(env, a.name);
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
