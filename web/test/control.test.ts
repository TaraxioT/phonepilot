// Remote control, the pure parts: gestures, keys, typing batches, paste, the frame loop's pacing, the new PhoneSummary
// fields, the timeline's user_action rows, and the overlays.
import type { DeviceCommand, PhoneSummary, RigStatus, StoredRunEvent } from "@phonepilot/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contentBox, gestureCommand, keyCommand, markOf, pasteChunks, toNorm, TypeBatcher, wheelCommand } from "../src/control";
import { FAIL_AFTER, FAST_MS, FrameLoop, IDLE_AFTER_MS, IDLE_MS, nextDelay } from "../src/liveFrames";
import { headerLine, rowLine, summarize } from "../src/phones";
import { describeUserAction, taskView } from "../src/timeline";
import { overlayOf } from "../src/components/RemoteScreen";
import { ApiRequestError } from "../src/api";

const box = { left: 100, top: 50, width: 450, height: 1000 };

describe("gestures", () => {
  it("the picture's own box excludes letterboxing", () => {
    // A 450×1000 frame in a 900×1000 element: bands of 225 px left and right.
    expect(contentBox({ left: 0, top: 0, width: 900, height: 1000 }, 450, 1000)).toEqual({ left: 225, top: 0, width: 450, height: 1000 });
    // A landscape 1000×450 frame in a 450×1000 element: bands above and below.
    expect(contentBox({ left: 0, top: 0, width: 450, height: 1000 }, 1000, 450)).toEqual({ left: 0, top: 398.75, width: 450, height: 202.5 });
    // A point in the band is not on the phone.
    expect(toNorm(100, 500, { left: 225, top: 0, width: 450, height: 1000 })).toBeNull();
    expect(toNorm(450, 500, { left: 225, top: 0, width: 450, height: 1000 })).toEqual({ x: 0.5, y: 0.5 });
  });

  it("a click is a tap at the normalised point", () => {
    expect(gestureCommand({ x: 325, y: 550, t: 0 }, { x: 328, y: 552, t: 120 }, box)).toEqual({ op: "tap", x: 0.5, y: 0.5, holdMs: 60 });
  });

  it("press and hold without moving is a long press with the real hold time, clamped to 300–5000 ms", () => {
    expect(gestureCommand({ x: 145, y: 150, t: 0 }, { x: 146, y: 150, t: 900 }, box)).toEqual({ op: "long_press", x: 0.1, y: 0.1, holdMs: 900 });
    expect(gestureCommand({ x: 145, y: 150, t: 0 }, { x: 145, y: 150, t: 9000 }, box)).toMatchObject({ op: "long_press", holdMs: 5000 });
    expect(gestureCommand({ x: 145, y: 150, t: 0 }, { x: 145, y: 150, t: 449 }, box)).toMatchObject({ op: "tap" });
  });

  it("a drag is a swipe from down to up with the real duration, clamped to 50–3000 ms and to the picture", () => {
    expect(gestureCommand({ x: 325, y: 850, t: 0 }, { x: 325, y: 250, t: 400 }, box))
      .toEqual({ op: "swipe", x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.2, durationMs: 400, steps: 20 });
    expect(gestureCommand({ x: 325, y: 850, t: 0 }, { x: 325, y: 830, t: 10 }, box)).toMatchObject({ op: "swipe", durationMs: 50 });
    expect(gestureCommand({ x: 325, y: 850, t: 0 }, { x: 900, y: -100, t: 7000 }, box)).toMatchObject({ x2: 1, y2: 0, durationMs: 3000 });
  });

  it("a press that starts in the letterbox band is nothing", () => {
    expect(gestureCommand({ x: 50, y: 500, t: 0 }, { x: 50, y: 500, t: 50 }, box)).toBeNull();
  });

  it("wheel: one gesture is one short swipe the same way as the scroll", () => {
    // Scrolling down 400 px: the finger moves up half... a 0.5 swipe, centred where the pointer is (kept inside the screen).
    expect(wheelCommand(0, 400, { x: 0.5, y: 0.5 })).toEqual({ op: "swipe", x1: 0.5, y1: 0.75, x2: 0.5, y2: 0.25, durationMs: 250, steps: 20 });
    expect(wheelCommand(0, -100, { x: 0.4, y: 0.5 })).toEqual({ op: "swipe", x1: 0.4, y1: 0.425, x2: 0.4, y2: 0.575, durationMs: 250, steps: 20 });
    expect(wheelCommand(300, 10, { x: 0.5, y: 0.3 })).toMatchObject({ op: "swipe", y1: 0.3, y2: 0.3, x1: 0.6875, x2: 0.3125 });
    expect(wheelCommand(1, 2, { x: 0.5, y: 0.5 })).toBeNull();
  });
});

describe("keys", () => {
  it("printable characters are text; named keys and combinations are key commands (⌘ is GUI)", () => {
    expect(keyCommand({ key: "a" })).toEqual({ kind: "text", text: "a" });
    expect(keyCommand({ key: "A", shiftKey: true })).toEqual({ kind: "text", text: "A" });
    expect(keyCommand({ key: " " })).toEqual({ kind: "text", text: " " });
    expect(keyCommand({ key: "Enter" })).toEqual({ kind: "command", cmd: { op: "key", key: "ENTER", mods: [] } });
    expect(keyCommand({ key: "Backspace" })).toEqual({ kind: "command", cmd: { op: "key", key: "BACKSPACE", mods: [] } });
    expect(keyCommand({ key: "Tab", shiftKey: true })).toEqual({ kind: "command", cmd: { op: "key", key: "TAB", mods: ["SHIFT"] } });
    for (const [key, name] of [["Delete", "DELETE"], ["ArrowUp", "UP"], ["ArrowDown", "DOWN"], ["ArrowLeft", "LEFT"], ["ArrowRight", "RIGHT"],
      ["Home", "HOME"], ["End", "END"], ["PageUp", "PAGE_UP"], ["PageDown", "PAGE_DOWN"]] as const) {
      expect(keyCommand({ key })).toEqual({ kind: "command", cmd: { op: "key", key: name, mods: [] } });
    }
    expect(keyCommand({ key: "c", ctrlKey: true })).toEqual({ kind: "command", cmd: { op: "key", key: "c", mods: ["CTRL"] } });
    expect(keyCommand({ key: "Z", metaKey: true, shiftKey: true })).toEqual({ kind: "command", cmd: { op: "key", key: "z", mods: ["GUI", "SHIFT"] } });
    expect(keyCommand({ key: " ", metaKey: true })).toEqual({ kind: "command", cmd: { op: "key", key: "SPACE", mods: ["GUI"] } });
    // ⌥A on a Mac gives "å": the key code says which key it was.
    expect(keyCommand({ key: "å", code: "KeyA", altKey: true })).toEqual({ kind: "command", cmd: { op: "key", key: "a", mods: ["ALT"] } });
  });

  it("the focus rule: Esc leaves, Shift+Esc goes to the phone; paste, ⌘K and ⌘. stay the page's", () => {
    expect(keyCommand({ key: "Escape" })).toEqual({ kind: "leave" });
    expect(keyCommand({ key: "Escape", shiftKey: true })).toEqual({ kind: "command", cmd: { op: "key", key: "ESC", mods: [] } });
    expect(keyCommand({ key: "v", metaKey: true })).toEqual({ kind: "pass" });
    expect(keyCommand({ key: "k", ctrlKey: true })).toEqual({ kind: "pass" });
    expect(keyCommand({ key: ".", metaKey: true })).toEqual({ kind: "pass" });
    expect(keyCommand({ key: "Shift", shiftKey: true })).toEqual({ kind: "pass" });
    expect(keyCommand({ key: "F5" })).toEqual({ kind: "pass" });
  });

  it("characters outside printable ASCII are not sent", () => {
    expect(keyCommand({ key: "é" })).toEqual({ kind: "unsupported" });
    expect(keyCommand({ key: "😀" })).toEqual({ kind: "unsupported" });
    expect(pasteChunks("héllo\r\nwörld\t!")).toEqual({ chunks: ["hllo\nwrld !"], dropped: true });
    expect(pasteChunks("plain")).toEqual({ chunks: ["plain"], dropped: false });
  });

  it("paste goes in chunks of at most 512", () => {
    const { chunks } = pasteChunks("x".repeat(1100));
    expect(chunks.map((c) => c.length)).toEqual([512, 512, 76]);
  });
});

describe("typing batches", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("characters wait 150 ms for the next, then go as one type; a key flushes them first", () => {
    const sent: DeviceCommand[] = [];
    const b = new TypeBatcher((c) => sent.push(c));
    b.push("h");
    vi.advanceTimersByTime(100);
    b.push("i");
    vi.advanceTimersByTime(149);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([{ op: "type", text: "hi", charDelayMs: 25 }]);
    b.push("o");
    b.push("k");
    b.flush();
    expect(sent.at(-1)).toEqual({ op: "type", text: "ok", charDelayMs: 25 });
    b.push("x".repeat(600));
    expect(sent.slice(-2).map((c) => (c.op === "type" ? c.text.length : 0))).toEqual([512, 88]);
  });
});

describe("marks", () => {
  it("taps ripple, swipes draw a line, typing and keys are short captions", () => {
    expect(markOf({ op: "tap", x: 0.2, y: 0.3, holdMs: 60 }, "ai", 1)).toEqual({ id: 1, who: "ai", kind: "tap", x: 0.2, y: 0.3 });
    expect(markOf({ op: "swipe", x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.2, durationMs: 300, steps: 20 }, "you", 2))
      .toEqual({ id: 2, who: "you", kind: "swipe", x: 0.5, y: 0.8, x2: 0.5, y2: 0.2 });
    expect(markOf({ op: "type", text: "I'll be there at 1", charDelayMs: 25 }, "ai", 3)).toMatchObject({ kind: "caption", text: "Typing “I'll b…”" });
    expect(markOf({ op: "key", key: "ENTER", mods: [] }, "ai", 4)).toMatchObject({ text: "Enter" });
    expect(markOf({ op: "key", key: "h", mods: ["GUI"] }, "ai", 5)).toMatchObject({ text: "Cmd+H" });
    expect(markOf({ op: "consumer", usage: "HOME" }, "you", 6)).toMatchObject({ text: "Home" });
    expect(markOf({ op: "status" }, "ai", 7)).toBeNull();
  });
});

describe("the frame loop", () => {
  const frame = { blob: new Blob(["x"]), w: 450, h: 1000, ts: 1 };
  function setup(fetchImpl?: () => Promise<typeof frame>) {
    let now = 1_000_000;
    let visible = true;
    let n = 0;
    let resolve: ((f: typeof frame) => void) | null = null;
    let reject: ((e: unknown) => void) | null = null;
    const revoked: string[] = [];
    const running: boolean[] = [];
    const loop = new FrameLoop("ph", {
      fetch: fetchImpl ?? (() => new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      })),
      now: () => now,
      visible: () => visible,
      toUrl: () => `blob:${++n}`,
      revoke: (u) => void revoked.push(u),
      onRunning: (_id, on) => void running.push(on),
    });
    return {
      loop, revoked, running,
      advance: (ms: number) => {
        now += ms;
        vi.advanceTimersByTime(ms);
      },
      ok: async () => {
        resolve!(frame);
        await vi.advanceTimersByTimeAsync(0);
      },
      fail: async (code = "phone_offline") => {
        reject!(new ApiRequestError(503, code));
        await vi.advanceTimersByTimeAsync(0);
      },
      hide: () => {
        visible = false;
        loop.visibility();
      },
      show: () => {
        visible = true;
        loop.visibility();
      },
    };
  }
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("paces: 150 ms while you use it or a task runs, about one a second after 20 s idle", () => {
    expect(nextDelay({ now: 10_000, lastInput: 9_000, taskRunning: false, failed: false })).toBe(FAST_MS);
    expect(nextDelay({ now: 10_000 + IDLE_AFTER_MS, lastInput: 10_000, taskRunning: false, failed: false })).toBe(IDLE_MS);
    expect(nextDelay({ now: 10_000 + IDLE_AFTER_MS, lastInput: 0, taskRunning: true, failed: false })).toBe(FAST_MS);
    expect(nextDelay({ now: 10_000, lastInput: 9_000, taskRunning: true, failed: true })).toBe(IDLE_MS);
  });

  it("one request in flight; the next only after it ends; input asks for one at once", async () => {
    const t = setup();
    t.loop.retain();
    t.loop.retain(); // the panel and the large view: still one loop
    expect(t.loop.requests).toBe(1);
    t.loop.input();
    t.loop.now();
    expect(t.loop.requests).toBe(1); // still in flight: noted for later
    await t.ok();
    expect(t.loop.requests).toBe(2); // the input's frame, at once
    await t.ok();
    expect(t.loop.state.frame?.url).toBe("blob:2");
    expect(t.revoked).toEqual(["blob:1"]); // the old picture's URL is let go
    t.advance(FAST_MS - 1);
    expect(t.loop.requests).toBe(2);
    t.advance(1);
    expect(t.loop.requests).toBe(3);
  });

  it("slows down without input, stops when hidden or nobody shows it, starts again when visible", async () => {
    const t = setup();
    t.loop.retain();
    await t.ok();
    t.advance(IDLE_MS - 1);
    expect(t.loop.requests).toBe(1);
    t.advance(1);
    expect(t.loop.requests).toBe(2);
    await t.ok();
    t.hide();
    expect(t.loop.state.running).toBe(false);
    t.advance(10_000);
    expect(t.loop.requests).toBe(2);
    t.show();
    expect(t.loop.requests).toBe(3);
    await t.ok();
    t.loop.release();
    t.advance(10_000);
    expect(t.loop.requests).toBe(3);
    expect(t.running).toEqual([true, false, true, false]);
  });

  it("keeps the last good picture when a request fails; says so only after repeated failures", async () => {
    const t = setup();
    t.loop.retain();
    await t.ok();
    const good = t.loop.state.frame;
    for (let i = 1; i < FAIL_AFTER; i++) {
      t.advance(IDLE_MS);
      await t.fail();
      expect(t.loop.state.frame).toBe(good);
      expect(t.loop.state.failing).toBe(false);
    }
    t.advance(IDLE_MS);
    await t.fail();
    expect(t.loop.state).toMatchObject({ frame: good, failing: true, error: "phone_offline" });
    t.advance(IDLE_MS);
    await t.ok();
    expect(t.loop.state.failing).toBe(false);
  });

  it("with nothing on screen yet, the first failure already says why", async () => {
    const t = setup();
    t.loop.retain();
    await t.fail();
    expect(t.loop.state.failing).toBe(true);
  });
});

// ── The phone model ──────────────────────────────────────────────────────────────────────────────────────────────
const row = (platform: "android" | "ios" = "android") => ({ id: "ph_a", name: "iQOO", platform, createdAt: 1, lastSeen: 1, clickerId: "clk_1",
  attachState: "attached" as const, setup: {} });
const status = (patch: Partial<NonNullable<RigStatus["phones"]>[number]> = {}, fw = "0.3.5", extra: Partial<RigStatus> = {}): RigStatus => ({
  rigId: "clk_1", paused: false, activeRunId: null, bridge: { online: true, fw, bleConnected: true, lastSeen: 1 }, phone: { online: true, lastSeen: 1 },
  phones: [{ id: "ph_a", name: "iQOO", platform: "android", online: true, active: true, lastSeen: 1, clickerConnected: true, ...patch }],
  clicker: { id: "clk_1", name: "Clicker F429", fw, features: { selectPhone: true, ui: true, iosAttach: true, unlock: fw === "0.3.5" } },
  ...extra,
});

describe("summarize: the unattended fields", () => {
  it("mirrors the server: screen, unlock, autoShare and bringUp", () => {
    const a = summarize(row(), status({ screen: "off", passcode: true }), null);
    expect(a).toMatchObject({ screen: "off", unlock: { supported: true, saved: true }, autoShare: "not_needed", bringUp: null });
    expect(summarize(row(), status({}), null)).toMatchObject({ screen: "unknown", unlock: { supported: true, saved: false } });
    expect(summarize(row(), status({}, "0.3.0"), null).unlock).toEqual({ supported: false, saved: false });
    expect(summarize(row("ios"), status({ platform: "ios", shareLearned: true }), null).autoShare).toBe("ready");
    expect(summarize(row("ios"), status({ platform: "ios" }), null).autoShare).toBe("needs_learning");
    const bringUp = { phoneId: "ph_a", step: "unlocking" as const, startedAt: 5 };
    expect(summarize(row(), status({}, "0.3.5", { bringUp }), null).bringUp).toEqual(bringUp);
    expect(summarize(row(), status({}, "0.3.5", { bringUp: { ...bringUp, phoneId: "ph_b" } }), null).bringUp).toBeNull();
    expect(summarize({ ...row(), clickerId: null, attachState: null }, null, null)).toMatchObject({ screen: "unknown",
      unlock: { supported: false, saved: false }, autoShare: "not_needed", bringUp: null });
  });

  it("status lines: Asleep, Locked and Waking… without breaking the order (working first, offline, Clicker offline)", () => {
    const base = summarize(row(), status({ screen: "off" }), null);
    expect(rowLine(base)).toEqual({ text: "Asleep", tone: "muted" });
    expect(headerLine(base)).toBe("Asleep · Clicker F429");
    const locked = { ...base, screen: "locked" as const };
    expect(rowLine(locked).text).toBe("Locked");
    expect(rowLine({ ...locked, activeRunId: "run_1" }).text).toBe("AI is working…");
    expect(rowLine({ ...locked, clicker: { ...locked.clicker, online: false } })).toEqual({ text: "Phonepilot Keyboard offline", tone: "danger" });
    const waking = { ...base, bringUp: { phoneId: "ph_a", step: "waking" as const, startedAt: 1 } };
    expect(rowLine(waking)).toEqual({ text: "Waking…", tone: "working" });
    expect(headerLine(waking)).toBe("Waking iQOO… · Clicker F429");
    expect(headerLine({ ...base, screen: "on" })).toBe("Ready · Clicker F429");
  });
});

// ── The timeline ─────────────────────────────────────────────────────────────────────────────────────────────────
const ev = (seq: number, event: StoredRunEvent["event"]): StoredRunEvent => ({ runId: "run_1", seq, ts: seq * 1000, event });

describe("timeline: the AI's actions and yours", () => {
  it("action events become steps and markers for AI tasks; command events don't add steps", () => {
    const view = taskView([
      ev(1, { type: "status", status: "running" }),
      ev(2, { type: "command", cmd: { op: "tap", x: 0.5, y: 0.41, holdMs: 60 }, ack: { t: "ack", id: "a", ok: true, durMs: 60 } }),
      ev(3, { type: "action", action: { op: "tap", x: 0.5, y: 0.41 }, ok: true }),
      ev(4, { type: "frame", frameKey: "frames/x/1.jpg", w: 450, h: 1000 }),
    ]);
    expect(view.steps.map((s) => s.text)).toEqual(["Tapped the screen"]);
    expect(view.shots[0]!.markers).toEqual([{ kind: "tap", x: 0.5, y: 0.41 }]);
  });

  it("user_action is its own row and marker, not counted as the AI's step", () => {
    const view = taskView([
      ev(1, { type: "action", action: { op: "open_app", name: "Settings" }, ok: true }),
      ev(2, { type: "agent_text", text: "Looking for Battery" }),
      ev(3, { type: "user_action", cmd: { op: "tap", x: 0.2, y: 0.3, holdMs: 60 }, ok: true }),
      ev(4, { type: "frame", frameKey: "frames/x/2.jpg", w: 450, h: 1000 }),
      ev(5, { type: "user_action", cmd: { op: "type", text: "hello", charDelayMs: 25 }, ok: true }),
      ev(6, { type: "user_action", cmd: { op: "consumer", usage: "HOME" }, ok: false }),
    ]);
    expect(view.steps.map((s) => [s.text, s.by ?? "ai", s.state])).toEqual([
      ["Opened Settings", "ai", "done"], ["You tapped", "you", "done"], ["You typed “hello”", "you", "done"], ["You pressed Home", "you", "failed"]]);
    expect(view.shots[0]).toMatchObject({ caption: "After you tapped", markers: [{ kind: "tap", x: 0.2, y: 0.3, by: "you" }] });
    // Your action doesn't hide what the AI says it's doing.
    expect(view.words).toBe("Looking for Battery");
  });

  it("describes your actions in plain words", () => {
    expect(describeUserAction({ op: "swipe", x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.2, durationMs: 300, steps: 20 })).toBe("You scrolled down");
    expect(describeUserAction({ op: "long_press", x: 0.5, y: 0.5, holdMs: 800 })).toBe("You pressed and held");
    expect(describeUserAction({ op: "key", key: "ENTER", mods: [] })).toBe("You pressed Enter");
    expect(describeUserAction({ op: "key", key: "c", mods: ["CTRL"] })).toBe("You pressed Ctrl+C");
    expect(describeUserAction({ op: "consumer", usage: "VOL_UP" })).toBe("You turned the volume up");
  });
});

// ── What covers the screen ───────────────────────────────────────────────────────────────────────────────────────
describe("overlays", () => {
  const phone = summarize(row(), status({ screen: "on" }), null) as PhoneSummary;
  const live = { frame: { url: "blob:1", w: 450, h: 1000, ts: 1 }, failures: 0, error: null, failing: false, running: true };
  it("bring-up first, then offline, asleep, locked, not sharing", () => {
    expect(overlayOf(phone, live, false)).toBeNull();
    expect(overlayOf({ ...phone, bringUp: { phoneId: "ph_a", step: "opening_app", startedAt: 1 } }, live, false))
      .toEqual({ kind: "bringing", text: "Opening Phonepilot…" });
    expect(overlayOf(phone, live, true)).toEqual({ kind: "bringing", text: "Waking iQOO…" });
    expect(overlayOf({ ...phone, online: false }, live, false)).toEqual({ kind: "offline" });
    expect(overlayOf({ ...phone, screen: "off" }, live, false)).toEqual({ kind: "asleep" });
    expect(overlayOf({ ...phone, screen: "locked" }, live, false)).toEqual({ kind: "locked" });
    expect(overlayOf(phone, { ...live, failing: true, error: "phone_offline" }, false)).toEqual({ kind: "not_sharing" });
    expect(overlayOf(phone, { ...live, frame: null, failing: true, error: "timeout" }, false)).toEqual({ kind: "no_picture" });
  });
});
