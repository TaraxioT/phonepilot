// The onboarding simulator: plays what the phones, the Clicker and the AI would do, so the whole story runs with no
// hardware (pnpm --filter ./web dev). Every change goes out the way the real hub sends it: a status or an event on the
// phone's UI socket. With autoplay on, each step follows the one before by itself; the dev panel (DevPanel.tsx) drives
// any step by hand. Tests call the same methods directly.
import type { RunEvent, SetupStep } from "@esp-auto/contracts";
import { appendEvent, frameOf, hub, hubIdOf, type MockDb, type MockPhone } from "./db";
import type { MockHubs } from "./handlers";
import type { Scene } from "./screens";

export type Model = "android" | "ios";
const MODEL_NAME: Record<Model, string> = { android: "iQOO", ios: "iPhone" };

type Script = Array<{ wait: number; event?: RunEvent; scene?: Scene; finish?: { outcome: "succeeded" | "failed"; summary: string } }>;

/** What the AI does for a prompt: a few steps, screenshots with taps, and an answer. */
export function scriptFor(prompt: string, platform: "ios" | "android"): Script {
  const p = prompt.toLowerCase();
  const open = (name: string): RunEvent => ({ type: "action", action: { op: "open_app", name }, ok: true });
  const tap = (x: number, y: number): RunEvent => ({ type: "action", action: { op: "tap", x, y }, ok: true });
  const say = (text: string): RunEvent => ({ type: "agent_text", text });
  if (p.includes("battery")) {
    return [
      { wait: 500, event: { type: "status", status: "running" } },
      { wait: 700, event: say("Opening Settings") },
      { wait: 900, event: open("Settings"), scene: "settings" },
      { wait: 900, event: say("Looking for Battery") },
      { wait: 1000, event: tap(0.5, 0.41), scene: "battery" },
      { wait: 1200, finish: { outcome: "succeeded", summary: "The battery is at 82% and charging. It will be full by 11:20." } },
    ];
  }
  if (p.includes("disturb") || p.includes("focus")) {
    return [
      { wait: 500, event: { type: "status", status: "running" } },
      { wait: 700, event: say("Opening Settings") },
      { wait: 900, event: open("Settings"), scene: "settings" },
      { wait: 900, event: tap(0.5, 0.6), scene: "dnd" },
      { wait: 900, event: say("Turning it on") },
      { wait: 900, event: tap(0.78, 0.25), scene: "dnd" },
      { wait: 1000, finish: { outcome: "succeeded", summary: "Do Not Disturb is on until you turn it off." } },
    ];
  }
  if (p.includes("whatsapp") || p.includes("mum") || p.includes("message")) {
    return [
      { wait: 500, event: { type: "status", status: "running" } },
      { wait: 700, event: say("Opening WhatsApp") },
      { wait: 900, event: open("WhatsApp"), scene: "whatsapp" },
      { wait: 900, event: say("Opening the chat with Mum") },
      { wait: 1000, event: tap(0.42, 0.25), scene: "chat" },
      { wait: 900, event: { type: "action", action: { op: "type", text: "On my way" }, ok: true } },
      { wait: 900, event: { type: "action", action: { op: "tap_text", text: "Send", occurrence: 1, approve: false }, ok: true }, scene: "chat" },
      { wait: 1000, finish: { outcome: "succeeded", summary: "Sent Mum “On my way” on WhatsApp." } },
    ];
  }
  if (p.includes("notification")) {
    return [
      { wait: 500, event: { type: "status", status: "running" } },
      { wait: 800, event: say("Opening the notifications") },
      { wait: 1000, event: { type: "action", action: { op: "swipe", x1: 0.5, y1: 0.02, x2: 0.5, y2: 0.6, durationMs: 300 }, ok: true }, scene: "notifications" },
      { wait: 1200, finish: { outcome: "succeeded", summary: "The latest is from Royal Mail: your parcel arrives today between 9 and 11." } },
    ];
  }
  return [
    { wait: 500, event: { type: "status", status: "running" } },
    { wait: 800, event: say("Looking at the screen") },
    { wait: 900, event: { type: "action", action: { op: "system", action: "home" }, ok: true }, scene: "home" },
    { wait: 900, event: say(platform === "ios" ? "Checking the iPhone's home screen" : "Checking the home screen") },
    { wait: 1000, event: tap(0.3, 0.3), scene: "home" },
    { wait: 1000, finish: { outcome: "succeeded", summary: `Done: “${prompt}”. The phone is back on its home screen.` } },
  ];
}

export class Simulator {
  autoplay: boolean;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private listeners = new Set<() => void>();

  constructor(private readonly db: MockDb, private readonly hubs: MockHubs, opts: { autoplay: boolean }) {
    this.autoplay = opts.autoplay;
  }

  // ── for the dev panel ──
  subscribe(l: () => void) {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }
  changed() {
    for (const l of this.listeners) l();
  }
  setAutoplay(on: boolean) {
    this.autoplay = on;
    this.changed();
  }
  /** Phones added on the computer whose code nobody has scanned yet. */
  waitingToScan(): MockPhone[] {
    return this.db.phones.filter((p) => !p.setup.linked);
  }
  /** Linked phones still missing a setup step the computer waits on. */
  waitingForSetup(): MockPhone[] {
    return this.db.phones.filter((p) => p.setup.linked && (!p.setup.screen || !p.setup.permissions));
  }
  waitingForBluetooth(): MockPhone[] {
    return this.db.phones.filter((p) => p.attachState === "pending");
  }
  cancelTimers() {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private later(ms: number, fn: () => void) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
  }

  private push(p: MockPhone) {
    this.hubs.pushStatus(hubIdOf(p));
    this.changed();
  }

  private step(p: MockPhone, step: SetupStep, detail?: string) {
    p.setup = { ...p.setup, [step]: { state: "done", at: this.db.now(), ...(detail ? { detail } : {}) } };
    p.lastSeen = this.db.now();
  }

  // ── hooks the handlers call ──
  phoneCreated(phoneId: string) {
    this.changed();
    if (this.autoplay) this.later(3_500, () => this.scan(phoneId));
  }
  attachStarted(phoneId: string) {
    this.changed();
    if (this.autoplay) this.later(2_500, () => this.finishAttach(phoneId));
  }
  runStarted(runId: string) {
    this.changed();
    if (this.autoplay) this.playTask(runId);
  }

  // ── what the phone does ──
  /**
   * The phone scans the code: PhoneBridge opens and links (setup `linked`). The first phone is an Android (iQOO), the
   * next an iPhone, unless a model is given. A phone still called "Phone N" gets the model's name, as you would type it.
   */
  scan(phoneId?: string, model?: Model) {
    const p = phoneId ? this.db.phones.find((x) => x.id === phoneId) : this.waitingToScan()[0];
    if (!p || p.setup.linked) return;
    const m: Model = model ?? (this.db.phones.filter((x) => x.setup.linked).some((x) => x.platform === "android") ? "ios" : "android");
    p.platform = m;
    if (/^Phone \d+$/.test(p.name)) {
      const same = this.db.phones.filter((x) => x.name.startsWith(MODEL_NAME[m])).length;
      p.name = same ? `${MODEL_NAME[m]} ${same + 1}` : MODEL_NAME[m];
    }
    p.online = true;
    p.scene = m === "ios" ? "lock" : "home";
    this.step(p, "linked");
    this.push(p);
    if (this.autoplay) {
      this.later(1_400, () => this.allowScreen(p.id));
      this.later(2_800, () => this.allowPermissions(p.id));
    }
  }
  /** "Let the AI see the screen" (Android) / "Show screen to the AI" (iPhone). */
  allowScreen(phoneId: string) {
    const p = this.db.phones.find((x) => x.id === phoneId);
    if (!p || p.setup.screen?.state === "done") return;
    p.sharing = true;
    this.step(p, "screen");
    this.push(p);
  }
  /** Notifications (Android) / AssistiveTouch (iPhone). */
  allowPermissions(phoneId: string) {
    const p = this.db.phones.find((x) => x.id === phoneId);
    if (!p || p.setup.permissions?.state === "done") return;
    this.step(p, "permissions");
    this.push(p);
  }
  /** The phone finishes the Bluetooth link: Clicker found, connected, a test tap, ready. */
  finishAttach(phoneId?: string) {
    const p = phoneId ? this.db.phones.find((x) => x.id === phoneId) : this.waitingForBluetooth()[0];
    if (!p || p.attachState !== "pending" || !p.clickerId) return;
    const c = this.db.clickers.find((x) => x.id === p.clickerId);
    this.step(p, "clicker_found", c?.name);
    this.step(p, "clicker_connected");
    p.attachState = "attached";
    this.push(p);
    this.later(this.autoplay ? 900 : 0, () => {
      this.step(p, "test_tap", "Tapped");
      this.step(p, "ready");
      this.push(p);
    });
  }
  setPhoneOnline(phoneId: string, online: boolean) {
    const p = this.db.phones.find((x) => x.id === phoneId);
    if (!p) return;
    p.online = online;
    p.lastSeen = this.db.now();
    this.push(p);
  }
  setClickerOnline(clickerId: string, online: boolean) {
    const c = this.db.clickers.find((x) => x.id === clickerId);
    if (!c) return;
    c.online = online;
    c.lastSeen = this.db.now();
    this.hubs.pushStatus(c.id);
    this.changed();
  }
  /** A brand-new Clicker joins the account (set up from a phone), online and not attached. */
  addClicker() {
    const n = this.db.clickers.length + 1;
    const hex = ["1B2C", "7E09", "C3A1", "55D0"][n % 4]!;
    this.db.clickers.push({ id: `clk_${hex.toLowerCase()}`, name: `Clicker ${hex}`, fw: "0.3.0", online: true, activePhoneId: null, lastSeen: this.db.now() });
    this.changed();
  }
  /** Closes every UI socket with 4005, as when a phone changes hub. The computer reconnects at once. */
  dropSockets(code = 4005) {
    for (const p of this.db.phones) this.hubs.closePhone(p.id, code);
  }

  // ── what the AI does ──
  emit(runId: string, event: RunEvent) {
    const run = this.db.runs.find((r) => r.id === runId);
    if (!run) return;
    if (event.type === "status") run.status = event.status;
    this.hubs.pushEvent(run.rigId, appendEvent(this.db, runId, event));
  }

  /** Ends a run the way the hub does: row first, Clicker freed, then the done event and the new status. */
  finish(runId: string, outcome: "succeeded" | "failed" | "cancelled", summary: string) {
    const run = this.db.runs.find((r) => r.id === runId);
    if (!run || run.endedAt) return;
    Object.assign(run, { status: outcome, summary, endedAt: this.db.now() });
    const h = hub(this.db, run.rigId);
    if (h.activeRunId === runId) h.activeRunId = null;
    this.emit(runId, { type: "done", outcome, summary });
    this.hubs.pushStatus(run.rigId);
    this.changed();
  }

  /** Plays the script for the run's prompt: steps and screenshots stream, then the answer. */
  playTask(runId: string) {
    const run = this.db.runs.find((r) => r.id === runId);
    const p = this.db.phones.find((x) => x.id === run?.phoneId);
    if (!run || !p) return;
    const prompt = run.prompt ?? this.db.recipes.find((r) => r.recipe.id === run.recipeId)?.recipe.name ?? "Routine";
    let at = 0;
    for (const s of scriptFor(prompt, p.platform)) {
      at += s.wait;
      this.later(at, () => {
        if (run.endedAt) return;
        if (s.event) this.emit(runId, s.event);
        if (s.scene) {
          p.scene = s.scene;
          this.emit(runId, { type: "frame", ...frameOf(this.db, p, s.scene) });
        }
        if (s.finish) this.finish(runId, s.finish.outcome, s.finish.summary);
      });
    }
  }

  /** Plays every step of a run at once (tests). */
  playTaskNow(runId: string) {
    const run = this.db.runs.find((r) => r.id === runId);
    const p = this.db.phones.find((x) => x.id === run?.phoneId);
    if (!run || !p) return;
    for (const s of scriptFor(run.prompt ?? "Routine", p.platform)) {
      if (s.event) this.emit(runId, s.event);
      if (s.scene) {
        p.scene = s.scene;
        this.emit(runId, { type: "frame", ...frameOf(this.db, p, s.scene) });
      }
      if (s.finish) this.finish(runId, s.finish.outcome, s.finish.summary);
    }
  }
}
