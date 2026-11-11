import { HubError, type ActionInput, type Platform, type PointerMode, Action, TYPE_CHUNK_MAX } from "@esp-auto/contracts";
import { describe, expect, test } from "vitest";
import { performAction, type ActionEnv } from "../src/index.js";
import { box, FakeHub, makeFrame, virtualSleep } from "../src/testing.js";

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
  test("run_shortcut on ios sends GUI+SPACE, type name, ENTER", async () => {
    const { hub, clock, env } = setup({ platform: "ios" });
    expect(await performAction(act({ op: "run_shortcut", name: "Morning" }), env)).toEqual({ ok: true });
    expect(hub.commands).toEqual([
      { op: "key", key: " ", mods: ["GUI"] },
      { op: "type", text: "Morning", charDelayMs: 25 },
      { op: "key", key: "ENTER", mods: [] },
    ]);
    expect(clock.slept).toEqual([500, 700]);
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

  test("open_app on android uses the search key", async () => {
    const { hub, clock, env } = setup({ platform: "android" });
    await performAction(act({ op: "open_app", name: "Chrome" }), env);
    expect(hub.commands).toEqual([
      { op: "consumer", usage: "SEARCH" },
      { op: "type", text: "Chrome", charDelayMs: 25 },
      { op: "key", key: "ENTER", mods: [] },
    ]);
    expect(clock.slept).toEqual([700, 700]);
  });

  test("a failed ack stops the sequence → bridge_error", async () => {
    const { hub, env } = setup();
    hub.onCommand = (c) => (c.op === "type" ? { ok: false, err: "ble_disconnected" } : undefined);
    const r = await performAction(act({ op: "run_shortcut", name: "Morning" }), env);
    expect(r).toMatchObject({ ok: false, error: "bridge_error" });
    if (r.ok) throw new Error();
    expect(r.detail).toContain("ble_disconnected");
    expect(hub.commands.map((c) => c.op)).toEqual(["key", "type"]);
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

  test("clipboard failure on android → mapped error", async () => {
    const { hub, env } = setup({ platform: "android" });
    hub.clipboardError = new HubError("phone_offline");
    expect(await performAction(act({ op: "type", text: "ü" }), env)).toMatchObject({ ok: false, error: "phone_offline" });
    expect(hub.commands).toEqual([]);
  });
});
