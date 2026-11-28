import { HubError, type ActionInput, type Platform, type PointerMode, Action, DeviceCommand, TYPE_CHUNK_MAX } from "@phonepilot/contracts";
import { describe, expect, test } from "vitest";
import { commandsOf, iosRunShortcutSequence, performAction, type ActionEnv } from "../src/index.js";
import { box, FakeHub, makeFrame, node, virtualSleep } from "../src/testing.js";

function setup(opts: { platform?: Platform; pointerMode?: PointerMode; hub?: FakeHub; params?: Record<string, string>; lastFrame?: ActionEnv["lastFrame"] } = {}) {
  const hub = opts.hub ?? new FakeHub();
  const clock = virtualSleep();
  const env: ActionEnv = {
    hub, platform: opts.platform ?? "ios", pointerMode: opts.pointerMode ?? "abs_mouse", sleep: clock.sleep, runId: "run1",
    ...(opts.params ? { params: opts.params } : {}), ...(opts.lastFrame ? { lastFrame: opts.lastFrame } : {}),
  };
  return { hub, clock, env };
}
const act = (a: ActionInput) => Action.parse(a);

describe("pointer actions", () => {
  test("tap sends a tap command with the run id", async () => {
    const { hub, env } = setup();
    expect(await performAction(act({ op: "tap", x: 0.25, y: 0.5 }), env)).toEqual({ ok: true });
    expect(hub.calls).toEqual([{ kind: "cmd", runId: "run1", cmd: { op: "tap", x: 0.25, y: 0.5, holdMs: 60 } }]);
  });

  test("tap_text taps the center of the matched box", async () => {
    const hub = new FakeHub([{ ocr: [box("Settings", 0.4, 0.8, 0.2, 0.04)] }]);
    const { env } = setup({ hub });
    const r = await performAction(act({ op: "tap_text", text: "settings" }), env);
    expect(r.ok).toBe(true);
    expect(r.frame?.ocr[0]?.text).toBe("Settings");
    expect(hub.calls[0]).toMatchObject({ kind: "frame", opts: { ocr: true, runId: "run1" } });
    const tap = hub.commands[0]!;
    expect(tap.op).toBe("tap");
    if (tap.op !== "tap") throw new Error();
    expect(tap.x).toBeCloseTo(0.5);
    expect(tap.y).toBeCloseTo(0.82);
  });

  test("tap_text missing → text_not_found with frame attached", async () => {
    const hub = new FakeHub([{ ocr: [box("Mail")] }]);
    const { env } = setup({ hub });
    const r = await performAction(act({ op: "tap_text", text: "Settings" }), env);
    expect(r).toMatchObject({ ok: false, error: "text_not_found" });
    expect(r.frame?.ocr[0]?.text).toBe("Mail");
    expect(hub.commands).toEqual([]);
  });

  test("tap_text uses occurrence and renders params", async () => {
    const hub = new FakeHub([{ ocr: [box("Bob", 0.1, 0.5), box("Bob", 0.1, 0.2)] }]);
    const { env } = setup({ hub, params: { who: "bob" } });
    await performAction(act({ op: "tap_text", text: "{{who}}", occurrence: 2 }), env);
    const tap = hub.commands[0]!;
    if (tap.op !== "tap") throw new Error();
    expect(tap.y).toBeCloseTo(0.52);
  });

  test("tap_text on a landscape fresh frame → landscape_unsupported", async () => {
    const hub = new FakeHub([{ w: 2340, h: 1080, ocr: [box("Settings")] }]);
    const { env } = setup({ hub });
    expect(await performAction(act({ op: "tap_text", text: "Settings" }), env)).toMatchObject({ ok: false, error: "landscape_unsupported" });
    expect(hub.commands).toEqual([]);
  });

  test("landscape lastFrame → landscape_unsupported for tap", async () => {
    const { hub, env } = setup({ lastFrame: makeFrame({ w: 2340, h: 1080 }) });
    for (const a of [act({ op: "tap", x: 0.5, y: 0.5 }), act({ op: "long_press", x: 0.5, y: 0.5 }), act({ op: "swipe", x1: 0, y1: 0, x2: 1, y2: 1 })]) {
      expect(await performAction(a, env)).toMatchObject({ ok: false, error: "landscape_unsupported" });
    }
    expect(hub.commands).toEqual([]);
  });

  test("portrait lastFrame does not block taps", async () => {
    const { env } = setup({ lastFrame: makeFrame({ w: 1080, h: 2340 }) });
    expect(await performAction(act({ op: "tap", x: 0.5, y: 0.5 }), env)).toEqual({ ok: true });
  });

  test("swipe on ios in rel_mouse mode → unsupported_on_platform", async () => {
    const { hub, env } = setup({ platform: "ios", pointerMode: "rel_mouse" });
    expect(await performAction(act({ op: "swipe", x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.2 }), env)).toMatchObject({ ok: false, error: "unsupported_on_platform" });
    expect(hub.commands).toEqual([]);
  });

  test("swipe and long_press pass their parameters", async () => {
    const { hub, env } = setup({ platform: "android", pointerMode: "touch" });
    await performAction(act({ op: "swipe", x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.2, durationMs: 400 }), env);
    await performAction(act({ op: "long_press", x: 0.3, y: 0.3, holdMs: 1200 }), env);
    expect(hub.commands).toEqual([
      { op: "swipe", x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.2, durationMs: 400, steps: 20 },
      { op: "long_press", x: 0.3, y: 0.3, holdMs: 1200 },
    ]);
  });
});

describe("shortcuts and apps", () => {
  test("run_shortcut on ios goes through Safari's shortcuts:// link (not Spotlight) and ends on the home screen", async () => {
    const { hub, clock, env } = setup({ platform: "ios" });
    expect(await performAction(act({ op: "run_shortcut", name: "Good Morning" }), env)).toEqual({ ok: true });
    expect(hub.commands).toEqual(commandsOf(iosRunShortcutSequence("Good Morning")).map((c) => DeviceCommand.parse(c)));
    expect(hub.commands).toContainEqual({ op: "type", text: "shortcuts://run-shortcut?name=Good%20Morning", charDelayMs: 25 });
    // Spotlight is opened only to find Safari, never typed the shortcut's name into.
    expect(hub.commands.filter((c) => c.op === "type").map((c) => c.op === "type" && c.text)).toEqual(["Safari", "shortcuts://run-shortcut?name=Good%20Morning"]);
    expect(clock.slept).toEqual(iosRunShortcutSequence("Good Morning").flatMap((s) => ("waitMs" in s ? [s.waitMs] : [])));
    expect(hub.calls.every((c) => c.kind !== "cmd" || c.runId === "run1")).toBe(true);
  });

  test("run_shortcut renders params into the link", async () => {
    const { hub, env } = setup({ platform: "ios", params: { scene: "Lights Off" } });
    expect(await performAction(act({ op: "run_shortcut", name: "{{scene}}" }), env)).toEqual({ ok: true });
    expect(hub.commands).toContainEqual({ op: "type", text: "shortcuts://run-shortcut?name=Lights%20Off", charDelayMs: 25 });
  });

  test("run_shortcut on android → unsupported_on_platform", async () => {
    const { hub, env } = setup({ platform: "android" });
    expect(await performAction(act({ op: "run_shortcut", name: "Morning" }), env)).toMatchObject({ ok: false, error: "unsupported_on_platform" });
    expect(hub.commands).toEqual([]);
  });

  test("open_app on ios uses Spotlight", async () => {
    const { hub, clock, env } = setup({ platform: "ios" });
    await performAction(act({ op: "open_app", name: "Settings" }), env);
    expect(hub.commands.map((c) => c.op)).toEqual(["key", "type", "key"]);
    expect(clock.slept).toEqual([500, 700]);
  });

  // Android launchers have no search key (spike S5): HOME, swipe up to the app drawer, tap "Search apps", type, tap the result.
  const searchBox = box("Search apps", 0.08, 0.1, 0.84, 0.04);
  const drawer = { ocr: [box("Calendar", 0.1, 0.3), box("Chrome", 0.4, 0.3), searchBox] };
  // After typing, the query is echoed in the search box (same place) and the result appears below it.
  const results = (name: string) => ({ ocr: [box(name, 0.08, 0.1, 0.84, 0.04), box(name, 0.4, 0.25, 0.2, 0.03)] });
  const tapAt = (c: { op: string; x?: number; y?: number } | undefined) => (c?.op === "tap" ? [c.x!, c.y!] : c);

  test("open_app on android: HOME, swipe up to the drawer, tap Search apps, type, tap the result", async () => {
    const hub = new FakeHub([drawer, results("Chrome")]);
    const { clock, env } = setup({ platform: "android", pointerMode: "touch", hub });
    expect(await performAction(act({ op: "open_app", name: "Chrome" }), env)).toEqual({ ok: true });
    const cmds = hub.commands;
    expect(cmds.slice(0, 2)).toEqual([
      { op: "consumer", usage: "HOME" },
      { op: "swipe", x1: 0.5, y1: 0.7, x2: 0.5, y2: 0.35, durationMs: 250, steps: 20 },
    ]);
    expect(tapAt(cmds[2])).toEqual([expect.closeTo(0.5), expect.closeTo(0.12)]);
    expect(cmds[3]).toEqual({ op: "type", text: "Chrome", charDelayMs: 25 });
    // The result below the search box is tapped, not the query echoed in the box.
    expect(tapAt(cmds[4])).toEqual([expect.closeTo(0.5), expect.closeTo(0.265)]);
    expect(cmds).toHaveLength(5);
    expect(clock.slept).toEqual([800, 700, 500]);
  });

  test("open_app on android waits for a slow drawer", async () => {
    const hub = new FakeHub([{ ocr: [box("Clock", 0.4, 0.5)] }, drawer, results("Chrome")]);
    const { clock, env } = setup({ platform: "android", pointerMode: "touch", hub });
    expect(await performAction(act({ op: "open_app", name: "Chrome" }), env)).toEqual({ ok: true });
    expect(clock.slept).toEqual([800, 700, 700, 500]);
  });

  test("open_app on android without a Search apps box → text_not_found, nothing typed", async () => {
    const hub = new FakeHub([{ ocr: [box("Clock", 0.4, 0.5)] }]);
    const { clock, env } = setup({ platform: "android", pointerMode: "touch", hub });
    const r = await performAction(act({ op: "open_app", name: "Chrome" }), env);
    expect(r).toMatchObject({ ok: false, error: "text_not_found" });
    if (r.ok) throw new Error();
    expect(r.detail).toContain("Search apps");
    expect(r.frame?.ocr[0]?.text).toBe("Clock");
    expect(hub.commands.map((c) => c.op)).toEqual(["consumer", "swipe"]);
    expect(clock.total()).toBe(800 + 700 + 3000);
  });

  test("open_app on android with no matching result → text_not_found; the echoed query is never tapped", async () => {
    const hub = new FakeHub([drawer, { ocr: [box("Chrome", 0.08, 0.1, 0.84, 0.04), box("No apps found", 0.3, 0.25)] }]);
    const { env } = setup({ platform: "android", pointerMode: "touch", hub });
    const r = await performAction(act({ op: "open_app", name: "Chrome" }), env);
    expect(r).toMatchObject({ ok: false, error: "text_not_found" });
    if (r.ok) throw new Error();
    expect(r.detail).toContain("Chrome");
    expect(hub.commands.map((c) => c.op)).toEqual(["consumer", "swipe", "tap", "type"]);
  });

  test("open_app on android pastes a non-ASCII name into the search box", async () => {
    const hub = new FakeHub([drawer, results("Café")]);
    const { env } = setup({ platform: "android", pointerMode: "touch", hub });
    expect(await performAction(act({ op: "open_app", name: "Café" }), env)).toEqual({ ok: true });
    expect(hub.calls.filter((c) => c.kind === "clipboard")).toEqual([{ kind: "clipboard", text: "Café" }]);
    expect(hub.commands.map((c) => c.op)).toEqual(["consumer", "swipe", "tap", "key", "tap"]);
  });

  test("open_app on android on a landscape frame → landscape_unsupported before tapping", async () => {
    const hub = new FakeHub([{ w: 2340, h: 1080, ...drawer }]);
    const { hub: h, env } = setup({ platform: "android", pointerMode: "touch", hub });
    expect(await performAction(act({ op: "open_app", name: "Chrome" }), env)).toMatchObject({ ok: false, error: "landscape_unsupported" });
    expect(h.commands.map((c) => c.op)).toEqual(["consumer", "swipe"]);
  });

  test("a failed ack stops the sequence → bridge_error", async () => {
    const { hub, env } = setup();
    hub.onCommand = (c) => (c.op === "type" ? { ok: false, err: "ble_disconnected" } : undefined);
    const r = await performAction(act({ op: "run_shortcut", name: "Morning" }), env);
    expect(r).toMatchObject({ ok: false, error: "bridge_error" });
    if (r.ok) throw new Error();
    expect(r.detail).toContain("ble_disconnected");
    // Home, ESC, ESC, Spotlight, then "Safari" refused: nothing after it.
    expect(hub.commands.map((c) => c.op)).toEqual(["key", "key", "key", "key", "type"]);
  });

  test("an ack failing with paused → paused", async () => {
    const { hub, env } = setup();
    hub.onCommand = () => ({ ok: false, err: "paused" });
    expect(await performAction(act({ op: "key", key: "a", mods: [] }), env)).toMatchObject({ ok: false, error: "paused" });
  });
});

describe("typing", () => {
  test("type renders params and sends ASCII text", async () => {
    const { hub, env } = setup({ params: { name: "Ann" } });
    await performAction(act({ op: "type", text: "Hi {{name}}\n" }), env);
    expect(hub.commands).toEqual([{ op: "type", text: "Hi Ann\n", charDelayMs: 25 }]);
  });

  test(`type splits long text into chunks of at most ${TYPE_CHUNK_MAX}`, async () => {
    const { hub, env } = setup();
    const text = "abcdefghij".repeat(120); // 1200
    await performAction(act({ op: "type", text }), env);
    const chunks = hub.commands.map((c) => (c.op === "type" ? c.text : ""));
    expect(chunks.map((c) => c.length)).toEqual([512, 512, 176]);
    expect(chunks.join("")).toBe(text);
  });

  test("non-ASCII text on iOS returns non_ascii_text", async () => {
    const { hub, env } = setup({ platform: "ios" });
    expect(await performAction(act({ op: "type", text: "café" }), env)).toMatchObject({ ok: false, error: "non_ascii_text" });
    expect(hub.calls).toEqual([]);
  });

  test("tab and carriage return count as non-ASCII for HID typing", async () => {
    const { env } = setup({ platform: "ios" });
    expect(await performAction(act({ op: "type", text: "a\tb" }), env)).toMatchObject({ ok: false, error: "non_ascii_text" });
  });

  test("non-ASCII text on android uses setClipboard then CTRL+V", async () => {
    const { hub, env } = setup({ platform: "android" });
    expect(await performAction(act({ op: "type", text: "café ☕" }), env)).toEqual({ ok: true });
    expect(hub.calls).toEqual([
      { kind: "clipboard", text: "café ☕" },
      { kind: "cmd", runId: "run1", cmd: { op: "key", key: "v", mods: ["CTRL"] } },
    ]);
  });

  test("non-ASCII app name on iOS → non_ascii_text before any key is sent", async () => {
    const { hub, env } = setup({ platform: "ios" });
    expect(await performAction(act({ op: "open_app", name: "Café" }), env)).toMatchObject({ ok: false, error: "non_ascii_text" });
    expect(hub.commands).toEqual([]);
  });

  test("renderParams failure surfaces as a thrown error", async () => {
    const { env } = setup();
    await expect(performAction(act({ op: "type", text: "{{nope}}" }), env)).rejects.toThrow(/unknown param/);
  });
});

describe("keys, system, wait", () => {
  test("key passes key and mods", async () => {
    const { hub, env } = setup();
    await performAction(act({ op: "key", key: "c", mods: ["GUI"] }), env);
    expect(hub.commands).toEqual([{ op: "key", key: "c", mods: ["GUI"] }]);
  });

  test("system uses the platform key table", async () => {
    const { hub, env } = setup({ platform: "android" });
    await performAction(act({ op: "system", action: "back" }), env);
    expect(hub.commands).toEqual([{ op: "consumer", usage: "BACK" }]);
  });

  test("system action missing on the platform → unsupported_on_platform", async () => {
    const { hub, env } = setup({ platform: "ios" });
    expect(await performAction(act({ op: "system", action: "back" }), env)).toMatchObject({ ok: false, error: "unsupported_on_platform" });
    expect(hub.commands).toEqual([]);
  });

  test("android has no search key (spike S5) → system search is unsupported_on_platform", async () => {
    const { hub, env } = setup({ platform: "android" });
    expect(await performAction(act({ op: "system", action: "search" }), env)).toMatchObject({ ok: false, error: "unsupported_on_platform" });
    expect(hub.commands).toEqual([]);
  });

  test("wait sleeps", async () => {
    const { clock, env } = setup();
    expect(await performAction(act({ op: "wait", ms: 1500 }), env)).toEqual({ ok: true });
    expect(clock.slept).toEqual([1500]);
  });
});

describe("expect", () => {
  test("expect succeeds when the text is on screen", async () => {
    const hub = new FakeHub([{ ocr: [box("Done")] }]);
    const { env, clock } = setup({ hub });
    const r = await performAction(act({ op: "expect", text: "done" }), env);
    expect(r.ok).toBe(true);
    expect(r.frame?.ocr[0]?.text).toBe("Done");
    expect(clock.slept).toEqual([]);
  });

  test("expect absent:true succeeds once text disappears", async () => {
    const hub = new FakeHub([{ ocr: [box("Loading")] }, { ocr: [box("Loading")] }, { ocr: [box("Inbox")] }]);
    const { env, clock } = setup({ hub });
    const r = await performAction(act({ op: "expect", text: "Loading", absent: true }), env);
    expect(r.ok).toBe(true);
    expect(clock.slept).toEqual([700, 700]);
  });

  test("expect times out → expect_timeout", async () => {
    const hub = new FakeHub([{ ocr: [box("Loading")] }]);
    const { env, clock } = setup({ hub });
    const r = await performAction(act({ op: "expect", text: "Done", timeoutMs: 3000 }), env);
    expect(r).toMatchObject({ ok: false, error: "expect_timeout" });
    expect(r.frame).toBeDefined();
    expect(clock.total()).toBeGreaterThanOrEqual(3000);
    expect(clock.total()).toBeLessThan(3700);
    expect(hub.calls.every((c) => c.kind === "frame" && c.opts.ocr === true)).toBe(true);
  });

  test("expect with timeoutMs 0 checks exactly once", async () => {
    const hub = new FakeHub([{ ocr: [] }]);
    const { env, clock } = setup({ hub });
    expect(await performAction(act({ op: "expect", text: "Done", timeoutMs: 0 }), env)).toMatchObject({ ok: false, error: "expect_timeout" });
    expect(hub.calls).toHaveLength(1);
    expect(clock.slept).toEqual([]);
  });
});

describe("hub errors", () => {
  test("maps phone_offline", async () => {
    const hub = new FakeHub([new HubError("phone_offline", "no phone socket")]);
    const { env } = setup({ hub });
    const r = await performAction(act({ op: "tap_text", text: "x" }), env);
    expect(r).toMatchObject({ ok: false, error: "phone_offline" });
    if (r.ok) throw new Error();
    expect(r.detail).toContain("no phone socket");
  });

  test("maps RPC-flattened errors by message prefix", async () => {
    for (const code of ["bridge_offline", "paused", "phone_offline"] as const) {
      const { hub, env } = setup();
      hub.onCommand = () => new Error(`${code}: flattened`);
      expect(await performAction(act({ op: "tap", x: 0.5, y: 0.5 }), env)).toMatchObject({ ok: false, error: code });
    }
  });

  test("other hub errors and unknown errors → bridge_error", async () => {
    for (const e of [new HubError("timeout"), new HubError("busy"), new Error("boom")]) {
      const { hub, env } = setup();
      hub.onCommand = () => e;
      expect(await performAction(act({ op: "key", key: "a", mods: [] }), env)).toMatchObject({ ok: false, error: "bridge_error" });
    }
  });

  test("needs_clicker → bridge_offline with needsClicker set, the code kept in the detail; nothing more is sent", async () => {
    const { hub, env } = setup();
    hub.onCommand = () => new HubError("needs_clicker", "the Phonepilot Keyboard serves iPhone now");
    const r = await performAction(act({ op: "tap", x: 0.5, y: 0.5 }), env);
    expect(r).toEqual({ ok: false, error: "bridge_offline", detail: "needs_clicker: the Phonepilot Keyboard serves iPhone now", needsClicker: true });
    expect(hub.commands).toHaveLength(1);
  });

  test("needs_clicker flattened over RPC, from a frame, and without a detail", async () => {
    const flat = setup();
    flat.hub.onCommand = () => new Error("needs_clicker: flattened");
    expect(await performAction(act({ op: "key", key: "a", mods: [] }), flat.env))
      .toEqual({ ok: false, error: "bridge_offline", detail: "needs_clicker: flattened", needsClicker: true });
    const frame = setup({ hub: new FakeHub([new HubError("needs_clicker")]) });
    expect(await performAction(act({ op: "tap_text", text: "x" }), frame.env))
      .toEqual({ ok: false, error: "bridge_offline", detail: "needs_clicker", needsClicker: true });
  });

  test("needs_clicker from a phone-side wait or a direct launch is not swallowed", async () => {
    const wait = new FakeHub().useTrees([new HubError("needs_clicker", "detached")]);
    const env = { ...setup({ hub: wait, platform: "android", pointerMode: "touch" }).env, support: {} };
    expect(await performAction(act({ op: "expect", text: "Done", timeoutMs: 1000 }), env)).toMatchObject({ ok: false, error: "bridge_offline", needsClicker: true });
    const launch = new FakeHub().useLaunch(new HubError("needs_clicker", "detached"));
    const env2 = setup({ hub: launch, platform: "android", pointerMode: "touch" }).env;
    expect(await performAction(act({ op: "open_app", name: "WhatsApp" }), env2)).toMatchObject({ ok: false, error: "bridge_offline", needsClicker: true });
    expect(launch.commands).toEqual([]);
  });

  test("plain bridge_offline and other errors carry no needsClicker", async () => {
    for (const e of [new HubError("bridge_offline"), new HubError("timeout"), new Error("boom")]) {
      const { hub, env } = setup();
      hub.onCommand = () => e;
      const r = await performAction(act({ op: "tap", x: 0.5, y: 0.5 }), env);
      expect(r.ok).toBe(false);
      expect(r).not.toHaveProperty("needsClicker");
    }
  });

  test("clipboard failure on android → mapped error", async () => {
    const { hub, env } = setup({ platform: "android" });
    hub.clipboardError = new HubError("phone_offline");
    expect(await performAction(act({ op: "type", text: "ü" }), env)).toMatchObject({ ok: false, error: "phone_offline" });
    expect(hub.commands).toEqual([]);
  });
});

// Android screen-share protection blanks WhatsApp's pixels but not its accessibility tree
// (an app that hides its window from capture): text actions fall back to a11y nodes.
describe("hidden frames (accessibility nodes only)", () => {
  const chat = { hidden: true, fg: "com.whatsapp", ocr: [], a11y: [
    node("Alice", 0.2, 0.4, 0.3, 0.03),
    node(undefined, 0.85, 0.9, 0.1, 0.05, { desc: "Send", cls: "android.widget.ImageButton", clickable: true }),
  ] };

  test("frames are requested with the accessibility tree", async () => {
    const hub = new FakeHub([chat]);
    const { env } = setup({ platform: "android", pointerMode: "touch", hub });
    await performAction(act({ op: "tap_text", text: "Alice" }), env);
    expect(hub.calls[0]).toMatchObject({ kind: "frame", opts: { ocr: true, a11y: true } });
  });

  test("tap_text taps the centre of a matching node (content description too)", async () => {
    const hub = new FakeHub([chat]);
    const { env } = setup({ platform: "android", pointerMode: "touch", hub });
    expect(await performAction(act({ op: "tap_text", text: "send" }), env)).toMatchObject({ ok: true });
    expect(await performAction(act({ op: "tap_text", text: "Alice" }), env)).toMatchObject({ ok: true });
    const [send, alice] = hub.commands;
    if (send?.op !== "tap" || alice?.op !== "tap") throw new Error();
    expect([send.x, send.y]).toEqual([expect.closeTo(0.9), expect.closeTo(0.925)]);
    expect([alice.x, alice.y]).toEqual([expect.closeTo(0.35), expect.closeTo(0.415)]);
  });

  test("tap_text with no node match → text_not_found with the hidden frame", async () => {
    const hub = new FakeHub([chat]);
    const { env } = setup({ platform: "android", pointerMode: "touch", hub });
    const r = await performAction(act({ op: "tap_text", text: "Bob" }), env);
    expect(r).toMatchObject({ ok: false, error: "text_not_found" });
    expect(r.frame?.hidden).toBe(true);
    expect(hub.commands).toEqual([]);
  });

  test("expect: a node match counts as present; absent waits until no source has it", async () => {
    const hub = new FakeHub([chat]);
    const { env } = setup({ platform: "android", pointerMode: "touch", hub });
    expect(await performAction(act({ op: "expect", text: "Alice", timeoutMs: 0 }), env)).toMatchObject({ ok: true });
    expect(await performAction(act({ op: "expect", text: "Alice", timeoutMs: 0, absent: true }), env)).toMatchObject({ ok: false, error: "expect_timeout" });
    expect(await performAction(act({ op: "expect", text: "Bob", timeoutMs: 0, absent: true }), env)).toMatchObject({ ok: true });
  });

  test("expect: either source counts (OCR on one, node on the other)", async () => {
    const hub = new FakeHub([{ ocr: [box("Typing…")], a11y: [node("Alice", 0.2, 0.4)] }]);
    const { env } = setup({ platform: "android", pointerMode: "touch", hub });
    expect(await performAction(act({ op: "expect", text: "Alice", timeoutMs: 0 }), env)).toMatchObject({ ok: true });
    expect(await performAction(act({ op: "expect", text: "Typing", timeoutMs: 0 }), env)).toMatchObject({ ok: true });
  });

  test("open_app on android works from accessibility nodes alone", async () => {
    const drawerA11y = { hidden: true, ocr: [], a11y: [node("Search apps", 0.08, 0.1, 0.84, 0.04, { editable: true })] };
    // The query is echoed in the search field (same bounds); the result is below it.
    const resultsA11y = { hidden: true, ocr: [], a11y: [node("WhatsApp", 0.08, 0.1, 0.84, 0.04, { editable: true }), node("WhatsApp", 0.4, 0.25, 0.2, 0.03)] };
    const hub = new FakeHub([drawerA11y, resultsA11y]);
    const { env } = setup({ platform: "android", pointerMode: "touch", hub });
    expect(await performAction(act({ op: "open_app", name: "WhatsApp" }), env)).toEqual({ ok: true });
    const taps = hub.commands.filter((c) => c.op === "tap");
    expect(taps.map((t) => (t.op === "tap" ? [t.x, t.y] : []))).toEqual([
      [expect.closeTo(0.5), expect.closeTo(0.12)],
      [expect.closeTo(0.5), expect.closeTo(0.265)],
    ]);
  });
});

// Android phones with UI events answer phone-side waits; others say unsupported_on_platform and frames are polled.
describe("phone-side waits (waitText)", () => {
  const android = (hub: FakeHub, support: ActionEnv["support"] = {}) => {
    const clock = virtualSleep();
    const env: ActionEnv = { hub, platform: "android", pointerMode: "touch", sleep: clock.sleep, runId: "run1", support };
    return { env, clock };
  };
  const kinds = (hub: FakeHub) => hub.calls.map((c) => c.kind);

  test("tap_text: a tree hit taps the node centre without fetching a frame", async () => {
    const hub = new FakeHub().useTrees([{ a11y: [node("Settings", 0.4, 0.5, 0.2, 0.04)] }]);
    const { env } = android(hub);
    const r = await performAction(act({ op: "tap_text", text: "settings" }), env);
    expect(r).toMatchObject({ ok: true, tree: { a11y: [{ text: "Settings" }] } });
    expect(r.frame).toBeUndefined();
    expect(kinds(hub)).toEqual(["wait", "cmd"]);
    expect(hub.calls[0]).toMatchObject({ kind: "wait", req: { text: "settings", absent: false, timeoutMs: 2000, quietMs: 150, runId: "run1" } });
    expect(hub.commands[0]).toMatchObject({ op: "tap", x: expect.closeTo(0.5), y: expect.closeTo(0.52) });
    expect(env.support).toEqual({ tree: true });
  });

  test("tap_text honours occurrence on the tree (reading order)", async () => {
    const hub = new FakeHub().useTrees([{ a11y: [node("Bob", 0.1, 0.5), node("Bob", 0.1, 0.2)] }]);
    const { env } = android(hub);
    await performAction(act({ op: "tap_text", text: "Bob", occurrence: 2 }), env);
    expect(hub.commands[0]).toMatchObject({ op: "tap", y: expect.closeTo(0.52) });
  });

  test("tap_text: a tree hit without the wanted occurrence checks one OCR frame", async () => {
    const hub = new FakeHub([{ ocr: [box("Bob", 0.1, 0.2), box("Bob", 0.1, 0.6)] }]).useTrees([{ a11y: [node("Bob", 0.1, 0.2)] }]);
    const { env } = android(hub);
    const r = await performAction(act({ op: "tap_text", text: "Bob", occurrence: 2 }), env);
    expect(r).toMatchObject({ ok: true, frame: { ocr: [{ text: "Bob" }, { text: "Bob" }] } });
    expect(kinds(hub)).toEqual(["wait", "frame", "cmd"]);
    expect(hub.commands[0]).toMatchObject({ op: "tap", y: expect.closeTo(0.62) });
  });

  test("tap_text: a miss in the tree falls back to one OCR frame (text only in pixels)", async () => {
    const hub = new FakeHub([{ ocr: [box("Play", 0.4, 0.5)] }]).useTrees([{ a11y: [node("Video")] }]);
    const { env } = android(hub);
    const r = await performAction(act({ op: "tap_text", text: "Play" }), env);
    expect(r).toMatchObject({ ok: true, frame: { ocr: [{ text: "Play" }] } });
    expect(kinds(hub)).toEqual(["wait", "frame", "cmd"]);
    expect(hub.calls[1]).toMatchObject({ kind: "frame", opts: { quietMs: 150 } });
  });

  test("tap_text: missing from both tree and pixels → text_not_found with the frame, nothing tapped", async () => {
    const hub = new FakeHub([{ ocr: [box("Mail")] }]).useTrees([{ a11y: [node("Inbox")] }]);
    const { env } = android(hub);
    const r = await performAction(act({ op: "tap_text", text: "Settings" }), env);
    expect(r).toMatchObject({ ok: false, error: "text_not_found", frame: { ocr: [{ text: "Mail" }] } });
    expect(hub.commands).toEqual([]);
  });

  test("tap_text on a landscape tree → landscape_unsupported", async () => {
    const hub = new FakeHub().useTrees([{ w: 2340, h: 1080, a11y: [node("Settings")] }]);
    const { env } = android(hub);
    expect(await performAction(act({ op: "tap_text", text: "Settings" }), env)).toMatchObject({ ok: false, error: "landscape_unsupported", tree: { w: 2340 } });
    expect(hub.commands).toEqual([]);
  });

  test("unsupported_on_platform: falls back to frames and remembers it for the rest of the run", async () => {
    const hub = new FakeHub([{ ocr: [box("Settings")] }]).useTrees([new HubError("unsupported_on_platform", "accessibility service off")]);
    const support = {};
    const { env } = android(hub, support);
    expect(await performAction(act({ op: "tap_text", text: "Settings" }), env)).toMatchObject({ ok: true, frame: {} });
    expect(support).toEqual({ tree: false });
    expect(await performAction(act({ op: "expect", text: "Settings", timeoutMs: 0 }), env)).toMatchObject({ ok: true, frame: {} });
    expect(kinds(hub)).toEqual(["wait", "frame", "cmd", "frame"]);
  });

  test("expect: a tree hit succeeds with the tree", async () => {
    const hub = new FakeHub().useTrees([{ a11y: [node("Loading")] }, { a11y: [node("Delivered")] }]);
    const { env } = android(hub);
    const r = await performAction(act({ op: "expect", text: "Delivered", timeoutMs: 5000 }), env);
    expect(r).toMatchObject({ ok: true, tree: { a11y: [{ text: "Delivered" }] } });
    expect(kinds(hub)).toEqual(["wait"]);
    expect(hub.calls[0]).toMatchObject({ req: { text: "Delivered", absent: false, timeoutMs: 5000 } });
  });

  test("expect: a tree miss that OCR finds still succeeds", async () => {
    const hub = new FakeHub([{ ocr: [box("Delivered")] }]).useTrees([{ a11y: [node("Chat")] }]);
    const { env } = android(hub);
    expect(await performAction(act({ op: "expect", text: "Delivered", timeoutMs: 3000 }), env)).toMatchObject({ ok: true, frame: {} });
    expect(kinds(hub)).toEqual(["wait", "frame"]);
  });

  test("expect: missing from tree and OCR → expect_timeout with the frame", async () => {
    const hub = new FakeHub([{ ocr: [box("Chat")] }]).useTrees([{ a11y: [node("Chat")] }]);
    const { env } = android(hub);
    const r = await performAction(act({ op: "expect", text: "Delivered", timeoutMs: 3000 }), env);
    expect(r).toMatchObject({ ok: false, error: "expect_timeout", frame: { ocr: [{ text: "Chat" }] } });
    if (r.ok) throw new Error();
    expect(r.detail).toContain("still absent after 3000 ms");
  });

  test("expect absent: confirmed on one frame; text still in pixels → polls the frames for the time left", async () => {
    const gone = new FakeHub([{ ocr: [] }]).useTrees([{ a11y: [] }]);
    expect(await performAction(act({ op: "expect", text: "Sending", timeoutMs: 2000, absent: true }), android(gone).env)).toMatchObject({ ok: true });
    expect(kinds(gone)).toEqual(["wait", "frame"]);
    expect(gone.calls[0]).toMatchObject({ req: { absent: true } });

    const pixels = new FakeHub([{ ocr: [box("Sending")] }]).useTrees([{ a11y: [] }]);
    const { env, clock } = android(pixels);
    expect(await performAction(act({ op: "expect", text: "Sending", timeoutMs: 1400, absent: true }), env)).toMatchObject({ ok: false, error: "expect_timeout" });
    // The time left is measured on the real clock, so a busy machine can shave a few ms off the fake sleeps.
    expect(clock.total()).toBeGreaterThanOrEqual(1380);
    expect(clock.total()).toBeLessThanOrEqual(1400);
  });

  test("other wait errors are mapped like any hub error", async () => {
    const hub = new FakeHub().useTrees([new HubError("phone_offline", "gone")]);
    expect(await performAction(act({ op: "expect", text: "x", timeoutMs: 0 }), android(hub).env)).toMatchObject({ ok: false, error: "phone_offline" });
  });

  test("a phone without waitText (iOS) polls frames as before, with quietMs on the frame request", async () => {
    const hub = new FakeHub([{ ocr: [box("Done")] }]);
    const { env } = setup({ hub });
    expect(await performAction(act({ op: "expect", text: "Done", timeoutMs: 0 }), env)).toMatchObject({ ok: true });
    expect(hub.calls).toEqual([{ kind: "frame", opts: { ocr: true, a11y: true, quietMs: 150, runId: "run1" } }]);
  });

  test("open_app on android uses phone-side waits for the drawer", async () => {
    const drawer = { a11y: [node("Search apps", 0.08, 0.1, 0.84, 0.04, { editable: true })] };
    const results = { a11y: [node("WhatsApp", 0.08, 0.1, 0.84, 0.04, { editable: true }), node("WhatsApp", 0.4, 0.25, 0.2, 0.03)] };
    const hub = new FakeHub().useTrees([drawer, results]);
    expect(await performAction(act({ op: "open_app", name: "WhatsApp" }), android(hub).env)).toMatchObject({ ok: true });
    expect(hub.calls.some((c) => c.kind === "frame")).toBe(false);
    const taps = hub.commands.filter((c) => c.op === "tap").map((t) => (t.op === "tap" ? [t.x, t.y] : []));
    expect(taps).toEqual([[expect.closeTo(0.5), expect.closeTo(0.12)], [expect.closeTo(0.5), expect.closeTo(0.265)]]);
  });

  test("lastScreen (a tree's size) is checked for landscape before taps", async () => {
    const { env, hub } = setup();
    expect(await performAction(act({ op: "tap", x: 0.5, y: 0.5 }), { ...env, lastScreen: { w: 2340, h: 1080 } })).toMatchObject({ ok: false, error: "landscape_unsupported" });
    expect(hub.commands).toEqual([]);
  });
});

describe("screenshot", () => {
  test("saves through the hub and returns the file name", async () => {
    const hub = new FakeHub().useScreenshots("Screenshot_1.png");
    const { env } = setup({ hub, platform: "android", pointerMode: "touch" });
    expect(await performAction(act({ op: "screenshot" }), env)).toEqual({ ok: true, saved: { name: "Screenshot_1.png" } });
    expect(hub.calls).toEqual([{ kind: "screenshot", runId: "run1" }]);
  });

  test("iPhone: the Keyboard presses Shift-Cmd-3 (saves to Photos); the hub's screenshot route isn't used", async () => {
    const hub = new FakeHub().useScreenshots("never.png");
    const { env } = setup({ hub, platform: "ios" });
    expect(await performAction(act({ op: "screenshot" }), env)).toEqual({ ok: true, saved: { name: "a screenshot in Photos" } });
    expect(hub.commands).toEqual([{ op: "key", key: "3", mods: ["GUI", "SHIFT"] }]);
    expect(hub.calls.filter((c) => c.kind === "screenshot")).toEqual([]);
  });

  test("Android hub without saveScreenshot → unsupported_on_platform", async () => {
    const { env } = setup({ platform: "android" });
    const r = await performAction(act({ op: "screenshot" }), env);
    expect(r).toMatchObject({ ok: false, error: "unsupported_on_platform" });
    if (r.ok) throw new Error();
    expect(r.detail).toContain("no screenshot route");
  });

  test("the phone saying unsupported_on_platform keeps that code; phone_offline stays phone_offline", async () => {
    const hub = new FakeHub().useScreenshots(new Error("unsupported_on_platform: phone app has no saveImage"));
    const r = await performAction(act({ op: "screenshot" }), setup({ hub, platform: "android" }).env);
    expect(r).toMatchObject({ ok: false, error: "unsupported_on_platform" });
    if (r.ok) throw new Error();
    expect(r.detail).toContain("no saveImage");
    const off = new FakeHub().useScreenshots(new HubError("phone_offline"));
    expect(await performAction(act({ op: "screenshot" }), setup({ hub: off, platform: "android" }).env)).toMatchObject({ ok: false, error: "phone_offline" });
  });
});

describe("open_app by direct launch (HubClient.launchApp)", () => {
  const apps = [{ label: "WhatsApp", pkg: "com.whatsapp" }, { label: "WhatsApp Business", pkg: "com.whatsapp.w4b" },
    { label: "Gmail", pkg: "com.google.android.gm" }, { label: "Google Mail Lite", pkg: "com.example.mail" }];
  const androidEnv = (hub: FakeHub, support = {}) => ({ ...setup({ hub, platform: "android", pointerMode: "touch" }).env, support });

  test("launches on the phone, then reads trees until the app is in front; no keys, no drawer", async () => {
    const hub = new FakeHub().useLaunch(apps).useTrees([{ fg: "com.android.launcher3" }, { fg: "com.whatsapp", a11y: [node("Chats")] }]);
    const support = {};
    const r = await performAction(act({ op: "open_app", name: "whatsapp" }), androidEnv(hub, support));
    expect(r).toMatchObject({ ok: true, launched: { pkg: "com.whatsapp", label: "WhatsApp" }, tree: { fg: "com.whatsapp" } });
    expect(hub.commands).toEqual([]);
    expect(hub.calls.map((c) => c.kind)).toEqual(["launch", "tree", "tree"]);
    expect(hub.calls[0]).toEqual({ kind: "launch", name: "whatsapp", runId: "run1" });
    expect(support).toEqual({ launch: true, tree: true });
  });

  test("gives up waiting for the foreground after LAUNCH_SETTLE_MS and returns the last tree", async () => {
    const hub = new FakeHub().useLaunch(apps).useTrees([{ fg: "com.android.launcher3" }]);
    const env = androidEnv(hub);
    const r = await performAction(act({ op: "open_app", name: "Gmail" }), env);
    expect(r).toMatchObject({ ok: true, launched: { pkg: "com.google.android.gm" }, tree: { fg: "com.android.launcher3" } });
    expect(hub.calls.filter((c) => c.kind === "tree").length).toBeGreaterThan(2);
  });

  test("not_found → text_not_found with the phone's words, and no drawer fallback", async () => {
    const hub = new FakeHub().useLaunch(apps).useTrees([{}]);
    const r = await performAction(act({ op: "open_app", name: "Signal" }), androidEnv(hub));
    expect(r).toMatchObject({ ok: false, error: "text_not_found" });
    if (r.ok) throw new Error();
    expect(r.detail).toBe('no app "Signal" on the phone (the phone said: no app called Signal on the phone); check the name, or look for it in the app drawer');
    expect(hub.commands).toEqual([]);
  });

  test("ambiguous (bad_request) → text_not_found listing the candidates", async () => {
    const hub = new FakeHub().useLaunch(apps).useTrees([{}]);
    const r = await performAction(act({ op: "open_app", name: "WhatsApp B" }), androidEnv(hub));
    expect(r.ok).toBe(true); // a single prefix match is not ambiguous
    const r2 = await performAction(act({ op: "open_app", name: "mail" }), androidEnv(hub));
    expect(r2).toMatchObject({ ok: false, error: "text_not_found" });
    if (r2.ok) throw new Error();
    expect(r2.detail).toContain("matches several apps");
    expect(r2.detail).toContain("Gmail (com.google.android.gm), Google Mail Lite (com.example.mail)");
    expect(r2.detail).toContain("exact label or the package name");
  });

  test("unsupported_on_platform → the drawer flow, and later open_app calls skip the launch", async () => {
    const drawer = { a11y: [node("Search apps", 0.08, 0.1, 0.84, 0.04, { editable: true })] };
    const results = { a11y: [node("WhatsApp", 0.08, 0.1, 0.84, 0.04, { editable: true }), node("WhatsApp", 0.4, 0.25, 0.2, 0.03)] };
    const hub = new FakeHub().useLaunch(new HubError("unsupported_on_platform", "no caps.launch")).useTrees([drawer, results, drawer, results]);
    const support = {};
    expect(await performAction(act({ op: "open_app", name: "WhatsApp" }), androidEnv(hub, support))).toEqual({ ok: true });
    expect(support).toMatchObject({ launch: false });
    expect(hub.commands[0]).toEqual({ op: "consumer", usage: "HOME" });
    await performAction(act({ op: "open_app", name: "WhatsApp" }), androidEnv(hub, support));
    expect(hub.calls.filter((c) => c.kind === "launch")).toHaveLength(1);
  });

  test("internal or timeout → the UI flow this time, launch still tried next time", async () => {
    const hub = new FakeHub([{ ocr: [box("Settings")] }]).useLaunch(new HubError("timeout", "no launch reply"));
    const support = {};
    const env = { ...setup({ hub, platform: "ios" }).env, support };
    expect(await performAction(act({ op: "open_app", name: "Settings" }), env)).toEqual({ ok: true });
    expect(hub.commands[0]).toEqual({ op: "key", key: " ", mods: ["GUI"] });
    expect(support).toEqual({});
  });

  test("phone_offline keeps its code (the caller rides it out)", async () => {
    const hub = new FakeHub().useLaunch(new HubError("phone_offline"));
    expect(await performAction(act({ op: "open_app", name: "WhatsApp" }), androidEnv(hub))).toMatchObject({ ok: false, error: "phone_offline" });
    expect(hub.commands).toEqual([]);
  });

  test("a phone without trees waits a moment after the launch and returns no screen", async () => {
    const hub = new FakeHub().useLaunch(apps);
    const { env, clock } = setup({ hub, platform: "android", pointerMode: "touch" });
    expect(await performAction(act({ op: "open_app", name: "Gmail" }), env)).toEqual({ ok: true, launched: { pkg: "com.google.android.gm", label: "Gmail" } });
    expect(clock.total()).toBe(1000);
  });
});
