import {
  Action, type ActionError, type DeviceCommandInput, type Frame, type HubClient, type Platform, type PointerMode, SYSTEM_KEYS,
  TYPE_CHUNK_MAX, type TreeSnapshot, type WaitTextResult,
  hubErrorCode,
} from "@phonepilot/contracts";
import { iosRunShortcutSequence, runSequence } from "./bringUp.js";
import { findOnFrame, type TextMatch } from "./findText.js";
import { treeView } from "./nodes.js";
import { renderParams } from "./renderParams.js";

/**
 * What the phone can do beyond frames, learnt as a run goes. Shared by every performAction call of one run or replay:
 * `tree` becomes false the first time the phone says unsupported_on_platform to a tree or wait (iOS, or Android with the
 * accessibility service off), and later actions poll frames straight away; `launch` becomes false the first time it says
 * so to launchApp (no caps.launch), and later open_app calls go straight to the UI flow.
 */
export interface TreeSupport { tree?: boolean; launch?: boolean }

export interface ActionEnv {
  hub: HubClient;
  platform: Platform;
  /** Callers fill this from RigStatus.bridge.mode. */
  pointerMode: PointerMode;
  params?: Record<string, string>;
  runId?: string;
  sleep(ms: number): Promise<void>;
  lastFrame?: Frame;
  /** Size of the latest screen the caller looked at (frame or tree), checked for landscape before tap, long_press and swipe. Defaults to lastFrame. */
  lastScreen?: { w: number; h: number };
  /** Pass the same object to every call of a run or replay (see TreeSupport). Without it each call finds out again. */
  support?: TreeSupport;
}

/**
 * `frame` or `tree` (at most one) is the latest screen performAction looked at (tap_text, expect, open_app); it may
 * predate the action. A tree comes from a phone-side wait and has no image. `saved` is the screenshot op's file name.
 * `needsClicker` (with error bridge_offline): the hub said needs_clicker, i.e. the phone has no attached Clicker serving
 * it now. ActionError has no such code, so bridge_offline carries it (not repairable, nothing reached the phone) and this
 * flag tells callers that waiting for a reconnect will not help.
 */
export type ActionResult =
  | { ok: true; frame?: Frame; tree?: TreeSnapshot; saved?: { name: string }; launched?: { pkg: string; label: string } }
  | { ok: false; error: ActionError; detail: string; frame?: Frame; tree?: TreeSnapshot; needsClicker?: true };

/** A screen performAction looked at: a frame, or a tree from a phone-side wait. */
type Seen = Frame | TreeSnapshot;
const isFrame = (s: Seen): s is Frame => "frameKey" in s;
type Lookable = Pick<Frame, "ocr" | "a11y" | "hidden">;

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
/**
 * After a direct launch (HubClient.launchApp): trees are read until the launched package is in front, at most this long;
 * a phone without trees just waits LAUNCH_NO_TREE_MS.
 */
export const LAUNCH_SETTLE_MS = 4000;
const LAUNCH_NO_TREE_MS = 1000;
const LAUNCH_POLL_MS = 250;
/** Phones with UI events settle a frame or tree once no event arrived for this long (others ignore it). */
export const QUIET_MS = 150;
/** tap_text's phone-side wait for its label (without one, tap_text looks at a single frame, as before). */
export const TAP_TEXT_WAIT_MS = 2000;
/** WaitRequest.text limit; longer texts are polled on frames. */
const WAIT_TEXT_MAX = 200;

/** Characters the bridge can type over HID: US-ASCII 0x20–0x7E plus \n. */
const HID_TYPABLE = /^[\x20-\x7E\n]*$/;

class Fail extends Error {
  constructor(readonly error: ActionError, readonly detail: string, readonly seen?: Seen, readonly needsClicker?: true) {
    super(`${error}: ${detail}`);
  }
}

function mapHubError(e: unknown): Fail {
  if (e instanceof Fail) return e;
  const code = hubErrorCode(e);
  const detail = e instanceof Error ? e.message : String(e);
  if (code === "bridge_offline" || code === "phone_offline" || code === "paused" || code === "unsupported_on_platform") return new Fail(code, detail);
  if (code === "needs_clicker") return new Fail("bridge_offline", detail.startsWith(code) ? detail : `${code}: ${detail}`, undefined, true);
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
  return env.hub.getFrame({ ocr: true, a11y: true, quietMs: QUIET_MS, ...(env.runId !== undefined ? { runId: env.runId } : {}) });
}

function assertPortrait(f: Seen | { w: number; h: number } | undefined): void {
  if (f && f.w > f.h) throw new Fail("landscape_unsupported", `frame is ${f.w}x${f.h}`, "ts" in f ? f : undefined);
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

/**
 * One phone-side wait for `text` (see WaitRequest), or null when the phone has none: no waitText, unsupported_on_platform
 * (remembered in env.support), or a text too long for a WaitRequest. Other errors propagate.
 */
async function phoneWait(env: ActionEnv, text: string, absent: boolean, timeoutMs: number): Promise<WaitTextResult | null> {
  if (!env.hub.waitText || env.support?.tree === false || text.length > WAIT_TEXT_MAX || !text.trim()) return null;
  try {
    const r = await env.hub.waitText({ text, absent, timeoutMs, quietMs: QUIET_MS, ...(env.runId !== undefined ? { runId: env.runId } : {}) });
    if (env.support) env.support.tree = true;
    return r;
  } catch (e) {
    if (hubErrorCode(e) !== "unsupported_on_platform") throw e;
    if (env.support) env.support.tree = false;
    return null;
  }
}

async function pollPick(env: ActionEnv, timeoutMs: number, pick: (f: Lookable) => TextMatch | null): Promise<{ m: TextMatch | null; seen: Seen }> {
  let m: TextMatch | null = null;
  const { f } = await pollFrames(env, timeoutMs, (fr) => (m = pick(fr)) !== null);
  return { m: m as TextMatch | null, seen: f };
}

/**
 * Looks for a match of `pick`, whose label contains `text`. With a phone-side wait: wait up to waitMs for `text` in the
 * tree and pick on it; a timeout is checked once more on an OCR frame (the text may only be in pixels), and a tree hit
 * that `pick` rejects (another occurrence, filtered out) polls frames for what is left of pollMs. Without one: polls
 * frames for pollMs (0 = a single frame).
 */
async function waitFind(env: ActionEnv, text: string, waitMs: number, pollMs: number, pick: (f: Lookable) => TextMatch | null): Promise<{ m: TextMatch | null; seen: Seen }> {
  const start = Date.now();
  const r = await phoneWait(env, text, false, waitMs);
  if (!r) return pollPick(env, pollMs, pick);
  if (r.hit) {
    const m = pick(treeView(r.tree));
    if (m) return { m, seen: r.tree };
    return pollPick(env, Math.max(0, pollMs - (Date.now() - start)), pick);
  }
  const f = await frame(env);
  return { m: pick(f), seen: f };
}

/** Waits until `pick` finds a match (tree, OCR or accessibility node), then taps its centre. Portrait only. */
async function waitAndTap(env: ActionEnv, timeoutMs: number, text: string, pick: (f: Lookable) => TextMatch | null, missing: string): Promise<TextMatch> {
  const { m, seen } = await waitFind(env, text, timeoutMs, timeoutMs, pick);
  if (!m) throw new Fail("text_not_found", `${missing} after ${timeoutMs} ms`, seen);
  assertPortrait(seen);
  await send(env, { op: "tap", x: m.cx, y: m.cy });
  return m;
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
  const searchBox = await waitAndTap(env, DRAWER_TIMEOUT_MS, DRAWER_SEARCH_LABEL, (f) => findOnFrame(f, DRAWER_SEARCH_LABEL),
    `"${DRAWER_SEARCH_LABEL}" not on screen after opening the app drawer`);
  await env.sleep(KEYBOARD_OPEN_MS);
  await typeText(env, name);
  // The query is echoed inside the search box; only boxes below it are results.
  const below = searchBox.y + searchBox.h;
  await waitAndTap(env, RESULTS_TIMEOUT_MS, name, (f) => findOnFrame(f, name, { where: (b) => b.y >= below }),
    `app "${name}" not in the app drawer search results`);
}

/**
 * Reads trees until `pkg` is the foreground app (or the tree does not say), at most LAUNCH_SETTLE_MS; returns the last
 * tree. Without trees: a fixed wait and no screen. Elapsed time is max(virtual sleep total, wall clock).
 */
async function settleLaunch(env: ActionEnv, pkg: string): Promise<TreeSnapshot | undefined> {
  if (!env.hub.getTree || env.support?.tree === false) {
    await env.sleep(LAUNCH_NO_TREE_MS);
    return undefined;
  }
  const start = Date.now();
  let slept = 0;
  for (;;) {
    let tree: TreeSnapshot;
    try {
      tree = await env.hub.getTree({ quietMs: QUIET_MS, ...(env.runId !== undefined ? { runId: env.runId } : {}) });
      if (env.support) env.support.tree = true;
    } catch (e) {
      if (hubErrorCode(e) !== "unsupported_on_platform") throw e;
      if (env.support) env.support.tree = false;
      await env.sleep(LAUNCH_NO_TREE_MS);
      return undefined;
    }
    const elapsed = Math.max(slept, Date.now() - start);
    if (tree.fg === undefined || tree.fg === pkg || elapsed >= LAUNCH_SETTLE_MS) return tree;
    await env.sleep(LAUNCH_POLL_MS);
    slept += LAUNCH_POLL_MS;
  }
}

/**
 * Asks the phone to open the app itself (HubClient.launchApp). null = use the UI flow instead: the hub has no launchApp,
 * the phone said unsupported_on_platform (remembered in env.support), or the launch failed for a reason that says nothing
 * about the app (internal, timeout, not_implemented). An app the phone does not have (not_found) or a name matching
 * several apps (bad_request) is a text_not_found with the phone's answer: no UI fallback, because the drawer search
 * matches launcher labels the same way and would only spend 10 s failing (or tap a store or web result instead).
 */
async function launchDirect(env: ActionEnv, name: string): Promise<{ pkg: string; label: string } | null> {
  if (!env.hub.launchApp || env.support?.launch === false) return null;
  try {
    const r = await env.hub.launchApp({ name, ...(env.runId !== undefined ? { runId: env.runId } : {}) });
    if (env.support) env.support.launch = true;
    return r;
  } catch (e) {
    const code = hubErrorCode(e);
    const said = (e instanceof Error ? e.message : String(e)).replace(/^[a-z_]+:\s*/, "");
    if (code === "unsupported_on_platform") {
      if (env.support) env.support.launch = false;
      return null;
    }
    if (code === "not_found") throw new Fail("text_not_found", `no app "${name}" on the phone (the phone said: ${said}); check the name, or look for it in the app drawer`);
    if (code === "bad_request") throw new Fail("text_not_found", `"${name}" matches several apps (the phone said: ${said}); call open_app again with the exact label or the package name`);
    if (code === "internal" || code === "timeout" || code === "not_implemented") return null;
    throw e;
  }
}

/** Direct launch when the phone can, else Spotlight (iOS) or the app drawer (Android). */
async function openApp(env: ActionEnv, name: string): Promise<RunOut> {
  const launched = await launchDirect(env, name);
  if (launched) {
    const tree = await settleLaunch(env, launched.pkg);
    return { launched, ...(tree ? { seen: tree } : {}) };
  }
  if (env.platform === "ios") await launchBySpotlight(env, name);
  else await launchFromDrawer(env, name);
  return undefined;
}

/**
 * Phone-side wait when the phone has one: a present-hit is final; an absent-hit is confirmed on one OCR frame (text can
 * be in pixels only) and polled for the time left if the frame disagrees; a timeout gets one OCR frame check before
 * expect_timeout. Otherwise frames are polled every EXPECT_POLL_MS.
 */
async function expectText(env: ActionEnv, text: string, timeoutMs: number, absent: boolean): Promise<Seen> {
  const done = (fr: Lookable) => (findOnFrame(fr, text) !== null) !== absent;
  const timedOut = (seen: Seen) => new Fail("expect_timeout", `"${text}" still ${absent ? "present" : "absent"} after ${timeoutMs} ms`, seen);
  const start = Date.now();
  const r = await phoneWait(env, text, absent, timeoutMs);
  if (r) {
    if (r.hit && !absent) return r.tree;
    const f = await frame(env);
    if (done(f)) return f;
    if (!r.hit) throw timedOut(f);
    const rest = await pollFrames(env, Math.max(0, timeoutMs - (Date.now() - start)), done);
    if (!rest.hit) throw timedOut(rest.f);
    return rest.f;
  }
  const { f, hit } = await pollFrames(env, timeoutMs, done);
  if (!hit) throw timedOut(f);
  return f;
}

/** iPhone: the keyboard's screenshot shortcut. It saves straight to Photos with no thumbnail and leaves the screen as it was
 *  (measured on iOS 27, 2026-11-29; Shift-Cmd-4 would open the markup editor instead). */
export const IOS_SCREENSHOT_KEY = { op: "key", key: "3", mods: ["GUI", "SHIFT"] } as const;
export const IOS_SCREENSHOT_NAME = "a screenshot in Photos";

async function saveScreenshot(env: ActionEnv): Promise<{ name: string }> {
  const unsupported = (why: string) => new Fail("unsupported_on_platform", `this phone cannot save a screenshot to its gallery (${why})`);
  if (env.platform === "ios") {
    await send(env, { ...IOS_SCREENSHOT_KEY, mods: [...IOS_SCREENSHOT_KEY.mods] });
    await env.sleep(600);
    return { name: IOS_SCREENSHOT_NAME };
  }
  if (!env.hub.saveScreenshot) throw unsupported("the hub has no screenshot route");
  try {
    return await env.hub.saveScreenshot(env.runId !== undefined ? { runId: env.runId } : {});
  } catch (e) {
    if (hubErrorCode(e) === "unsupported_on_platform") throw unsupported(e instanceof Error ? e.message : String(e));
    throw e;
  }
}

type RunOut = { seen?: Seen; saved?: { name: string }; launched?: { pkg: string; label: string } } | undefined;

async function run(a: Action, env: ActionEnv): Promise<RunOut> {
  const last = env.lastScreen ?? env.lastFrame;
  switch (a.op) {
    case "tap":
      assertPortrait(last);
      await send(env, { op: "tap", x: a.x, y: a.y });
      return;
    case "long_press":
      assertPortrait(last);
      await send(env, { op: "long_press", x: a.x, y: a.y, holdMs: a.holdMs });
      return;
    case "swipe":
      assertPortrait(last);
      if (env.platform === "ios" && env.pointerMode === "rel_mouse") {
        throw new Fail("unsupported_on_platform", "iOS turns relative-mouse drags into taps; swipe needs abs_mouse");
      }
      await send(env, { op: "swipe", x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2, durationMs: a.durationMs });
      return;
    case "tap_text": {
      const text = a.text;
      const { m, seen } = await waitFind(env, text, TAP_TEXT_WAIT_MS, 0, (f) => findOnFrame(f, text, { occurrence: a.occurrence }));
      assertPortrait(seen);
      // A miss always ends on a frame (waitFind checks pixels last).
      const hidden = isFrame(seen) && seen.hidden;
      if (!m) throw new Fail("text_not_found", `"${text}" (occurrence ${a.occurrence}) not on screen${hidden ? " or in the accessibility tree" : ""}`, seen);
      await send(env, { op: "tap", x: m.cx, y: m.cy });
      return { seen };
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
      // Safari's shortcuts:// link, not Spotlight: Spotlight can rank another shortcut (or a contact) first (bringUp.ts).
      await runSequence(iosRunShortcutSequence(a.name), (c) => send(env, c), env.sleep);
      return;
    case "open_app":
      return openApp(env, a.name);
    case "expect":
      return { seen: await expectText(env, a.text, a.timeoutMs, a.absent) };
    case "wait":
      await env.sleep(a.ms);
      return;
    case "screenshot":
      return { saved: await saveScreenshot(env) };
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
 * their code; needs_clicker becomes bridge_offline with needsClicker set; everything else is bridge_error). Throws only
 * for caller bugs: an invalid action or an unknown {{param}}.
 */
export async function performAction(action: Action, env: ActionEnv): Promise<ActionResult> {
  // Render up front so an unknown param throws before anything reaches the phone.
  const a = renderAction(Action.parse(action), env.params ?? {});
  try {
    const out = await run(a, env);
    return { ok: true, ...seenField(out?.seen), ...(out?.saved ? { saved: out.saved } : {}), ...(out?.launched ? { launched: out.launched } : {}) };
  } catch (e) {
    const f = mapHubError(e);
    return { ok: false, error: f.error, detail: f.detail, ...seenField(f.seen), ...(f.needsClicker ? { needsClicker: true as const } : {}) };
  }
}

const seenField = (s: Seen | undefined): { frame?: Frame; tree?: TreeSnapshot } => (!s ? {} : isFrame(s) ? { frame: s } : { tree: s });
