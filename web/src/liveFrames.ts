// The live screen's pictures: one loop per phone, however many views show it (the side panel and the large view
// share it). POST …/live-frame → blob → object URL (the old one revoked). Pacing: the next request as soon as the last
// one ends, no sooner than FAST_MS, while the person is using the screen or a task is running; about one a second after
// IDLE_AFTER_MS without input; none while the tab is hidden or nobody shows the phone. One request in flight per phone.
// A failed request keeps the last good picture; `failing` turns on only after FAIL_AFTER failures in a row (at once
// when there is no picture yet).
import { useEffect, useSyncExternalStore } from "react";
import { api, errorCode, type LiveFrameBlob } from "./api";
import { setPanelPolling } from "./live";

export const FAST_MS = 150;
export const IDLE_MS = 1_000;
export const IDLE_AFTER_MS = 20_000;
export const FAIL_AFTER = 3;
/** Live frames are small: the longer side of the picture (px) and its JPEG quality (LiveFrameRequest). */
export const LIVE_MAX_SIDE = 720;
export const LIVE_QUALITY = 0.5;

export type LiveFrame = { url: string; w: number; h: number; ts: number };
export type LiveState = {
  frame: LiveFrame | null;
  /** Failures in a row since the last good picture. */
  failures: number;
  /** The last failure's error code (phone_offline, timeout …), or null. */
  error: string | null;
  /** Repeated failures (or a failure with nothing on screen yet): show the "not sharing" words. */
  failing: boolean;
  /** The loop is fetching (somebody shows the phone and the tab is visible). */
  running: boolean;
};

/** How long to wait before the next request (pure; test/control.test.ts). */
export function nextDelay(o: { now: number; lastInput: number; taskRunning: boolean; failed: boolean }): number {
  if (o.failed) return IDLE_MS;
  if (o.taskRunning || o.now - o.lastInput < IDLE_AFTER_MS) return FAST_MS;
  return IDLE_MS;
}

export type LoopDeps = {
  fetch: (phoneId: string) => Promise<LiveFrameBlob>;
  now: () => number;
  visible: () => boolean;
  toUrl: (blob: Blob) => string;
  revoke: (url: string) => void;
  onRunning?: (phoneId: string, running: boolean) => void;
};

const IDLE: LiveState = { frame: null, failures: 0, error: null, failing: false, running: false };

/** One phone's loop. Exported for tests; views use useLiveFrames. */
export class FrameLoop {
  state: LiveState = IDLE;
  private refs = 0;
  private inFlight = false;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastInput = Number.NEGATIVE_INFINITY;
  private task = false;
  private listeners = new Set<() => void>();
  /** Requests started (tests). */
  requests = 0;

  constructor(readonly phoneId: string, private readonly deps: LoopDeps) {}

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  private set(patch: Partial<LiveState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  retain() {
    this.refs += 1;
    if (this.refs === 1) this.resume();
  }
  release() {
    this.refs = Math.max(0, this.refs - 1);
    if (this.refs === 0) this.halt();
  }
  /** Stops for good (tests). */
  stop() {
    this.refs = 0;
    this.halt();
  }
  /** The person used the screen: fast frames for a while, and one at once. */
  input() {
    this.lastInput = this.deps.now();
    this.now();
  }
  setTask(running: boolean) {
    this.task = running;
  }
  /** Fetch at once (after a command), or as soon as the one in flight ends. */
  now() {
    if (!this.active()) return;
    if (this.inFlight) {
      this.again = true;
      return;
    }
    this.clear();
    void this.tick();
  }
  /** The tab became visible or hidden. */
  visibility() {
    if (this.refs === 0) return;
    if (this.deps.visible()) this.resume();
    else this.halt();
  }

  private active() {
    return this.refs > 0 && this.deps.visible();
  }
  private resume() {
    if (!this.active()) return;
    if (!this.state.running) {
      this.set({ running: true });
      this.deps.onRunning?.(this.phoneId, true);
    }
    if (!this.inFlight && !this.timer) void this.tick();
  }
  private halt() {
    this.clear();
    this.again = false;
    if (this.state.running) {
      this.set({ running: false });
      this.deps.onRunning?.(this.phoneId, false);
    }
  }
  private clear() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async tick() {
    if (this.inFlight || !this.active()) return;
    this.inFlight = true;
    this.again = false;
    this.requests += 1;
    let failed = false;
    try {
      const f = await this.deps.fetch(this.phoneId);
      const url = this.deps.toUrl(f.blob);
      const old = this.state.frame;
      this.set({ frame: { url, w: f.w, h: f.h, ts: f.ts }, failures: 0, error: null, failing: false });
      if (old) this.deps.revoke(old.url);
    } catch (e) {
      failed = true;
      const failures = this.state.failures + 1;
      this.set({ failures, error: errorCode(e), failing: failures >= FAIL_AFTER || !this.state.frame });
    } finally {
      this.inFlight = false;
    }
    if (!this.active()) return;
    if (this.again) {
      void this.tick();
      return;
    }
    const delay = nextDelay({ now: this.deps.now(), lastInput: this.lastInput, taskRunning: this.task, failed });
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, delay);
  }
}

// ── One loop per phone for the page ──────────────────────────────────────────────────────────────────────────────
const loops = new Map<string, FrameLoop>();
const pageDeps: LoopDeps = {
  fetch: (phoneId) => api.liveFrame(phoneId, { maxSide: LIVE_MAX_SIDE, quality: LIVE_QUALITY }),
  now: () => Date.now(),
  visible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
  toUrl: (blob) => URL.createObjectURL(blob),
  revoke: (url) => URL.revokeObjectURL(url),
  // The sidebar's slower snapshot refresh skips a phone whose screen is live here.
  onRunning: (phoneId, running) => setPanelPolling(phoneId, running),
};
let watchingVisibility = false;

export function frameLoop(phoneId: string): FrameLoop {
  let loop = loops.get(phoneId);
  if (!loop) loops.set(phoneId, (loop = new FrameLoop(phoneId, pageDeps)));
  if (!watchingVisibility && typeof document !== "undefined") {
    watchingVisibility = true;
    document.addEventListener("visibilitychange", () => {
      for (const l of loops.values()) l.visibility();
    });
  }
  return loop;
}

/** Test helper: forget every loop (their timers stop with their views). */
export function resetFrameLoops() {
  for (const l of loops.values()) {
    l.stop();
    if (l.state.frame) pageDeps.revoke(l.state.frame.url);
  }
  loops.clear();
  picks.clear();
}

/** The phone's live pictures while `enabled` (the view is shown and the phone online). */
export function useLiveFrames(phoneId: string, enabled: boolean, taskRunning: boolean): { state: LiveState; loop: FrameLoop } {
  const loop = frameLoop(phoneId);
  const state = useSyncExternalStore(loop.subscribe, () => loop.state, () => IDLE);
  useEffect(() => loop.setTask(taskRunning), [loop, taskRunning]);
  useEffect(() => {
    if (!enabled) return;
    loop.retain();
    return () => loop.release();
  }, [loop, enabled]);
  return { state, loop };
}

/** Whether a phone_offline failure means "not sharing its screen" (the words the panel already uses). */
export const notSharing = (s: LiveState) => s.failing && s.error === "phone_offline";

/** The phone's newest live picture, if a view has fetched one (the sidebar's avatar shows it without fetching). */
export function useLiveFrame(phoneId: string): LiveFrame | null {
  const loop = frameLoop(phoneId);
  return useSyncExternalStore(loop.subscribe, () => loop.state, () => IDLE).frame;
}

// ── Picking a point on the live screen (Teach by hand: "click where Start Sharing is") ─────────────────────────
type Pick = (p: { x: number; y: number }) => void;
const picks = new Map<string, Pick>();
const pickListeners = new Set<() => void>();
let pickVersion = 0;
const pickChanged = () => {
  pickVersion++;
  for (const l of pickListeners) l();
};
/** The next tap on this phone's live screen is a point for `onPick`, not a tap on the phone. */
export function startPick(phoneId: string, onPick: Pick) {
  picks.set(phoneId, onPick);
  pickChanged();
}
export function cancelPick(phoneId: string) {
  if (picks.delete(phoneId)) pickChanged();
}
/** Takes the waiting pick, if any. */
export function takePick(phoneId: string): Pick | null {
  const p = picks.get(phoneId) ?? null;
  if (p) cancelPick(phoneId);
  return p;
}
export function usePicking(phoneId: string): boolean {
  useSyncExternalStore((l) => {
    pickListeners.add(l);
    return () => void pickListeners.delete(l);
  }, () => pickVersion, () => 0);
  return picks.has(phoneId);
}
