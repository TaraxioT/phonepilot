// The onboarding simulator: plays what the phones, the Clicker and the AI would do, so the whole story runs with no
// hardware (pnpm --filter ./web dev). Every change goes out the way the real hub sends it: a status or an event on the
// phone's UI socket. With autoplay on, each step follows the one before by itself; the dev panel (DevPanel.tsx) drives
// any step by hand. Tests call the same methods directly.
import { type Action, type BringUpStep, clickerFeatures, type DeviceCommand, type HubErrorCode, type RunEvent, type SetupStep,
  SYSTEM_KEYS } from "@phonepilot/contracts";
import { appendEvent, frameOf, hub, hubIdOf, type MockDb, type MockPhone } from "./db";
import type { MockHubs } from "./handlers";
import { homeAppAt, listRowAt, type Scene } from "./screens";

/** The Clicker commands an action becomes (what the hub sends and streams as `command` events). */
export function commandsFor(a: Action, platform: "ios" | "android"): DeviceCommand[] {
  switch (a.op) {
    case "tap": return [{ op: "tap", x: a.x, y: a.y, holdMs: 60 }];
    case "tap_text": return [{ op: "tap", x: 0.5, y: 0.6, holdMs: 60 }];
    case "long_press": return [{ op: "long_press", x: a.x, y: a.y, holdMs: a.holdMs }];
    case "swipe": return [{ op: "swipe", x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2, durationMs: a.durationMs, steps: 20 }];
    case "type": return [{ op: "type", text: a.text.slice(0, 512), charDelayMs: 25 }];
    case "key": return [{ op: "key", key: a.key, mods: a.mods }];
    case "system": return SYSTEM_KEYS[platform][a.action] ?? [];
    default: return [];
  }
}

/** A refusal the simulated hub answers with (code + the sentence in detail). */
export type SimRefusal = { error: HubErrorCode; detail: string };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
    this.db.clickers.push({ id: `clk_${hex.toLowerCase()}`, name: `Phonepilot Keyboard ${hex}`, fw: "0.3.0", online: true, activePhoneId: null, lastSeen: this.db.now() });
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

  /** An AI action as the hub and the AI send it: the Clicker's command(s) first, then the action with its outcome. */
  private emitAction(runId: string, p: MockPhone, e: RunEvent) {
    if (e.type === "action") {
      for (const cmd of commandsFor(e.action, p.platform)) {
        this.emit(runId, { type: "command", cmd, ack: { t: "ack", id: `sim${this.db.seq++}`, ok: true, durMs: 80 } });
        this.applyCommand(p, cmd, false);
      }
    }
    this.emit(runId, e);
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
        if (s.event) this.emitAction(runId, p, s.event);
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
      if (s.event) this.emitAction(runId, p, s.event);
      if (s.scene) {
        p.scene = s.scene;
        this.emit(runId, { type: "frame", ...frameOf(this.db, p, s.scene) });
      }
      if (s.finish) this.finish(runId, s.finish.outcome, s.finish.summary);
    }
  }

  // ── unattended: the phone's screen, its unlock code, remote control ──
  private phone(phoneId: string) {
    return this.db.phones.find((x) => x.id === phoneId);
  }
  /** Dev panel: the phone goes dark, shows its lock screen, or wakes. */
  setPower(phoneId: string, power: "on" | "off" | "locked") {
    const p = this.phone(phoneId);
    if (!p) return;
    p.power = power;
    p.typed = "";
    if (power === "on" && p.scene === "lock") p.scene = "home";
    this.push(p);
  }
  /** Dev panel: someone else uses the phone from another window while a task runs (a user_action the hub records). */
  someoneTaps(phoneId: string) {
    const p = this.phone(phoneId);
    const runId = p ? hub(this.db, hubIdOf(p)).activeRunId : null;
    if (!p || !runId) return;
    const cmd: DeviceCommand = { op: "tap", x: 0.3, y: 0.7, holdMs: 60 };
    this.applyCommand(p, cmd, true);
    this.emit(runId, { type: "user_action", cmd, ok: true });
  }

  /**
   * What a command does to the simulated phone: taps open apps and rows, Home and Back move between scenes, typing
   * fills the chat's field (or the lock screen's code), the power key locks and wakes. Pushes a status when the
   * screen's state changed.
   */
  applyCommand(p: MockPhone, cmd: DeviceCommand, push = true) {
    const before = p.power ?? "on";
    const now = this.db.now();
    const go = (scene: Scene) => {
      p.scene = scene;
      if (scene !== "chat") p.typed = "";
    };
    if (cmd.op === "tap" || cmd.op === "long_press") p.touch = { x: cmd.x, y: cmd.y, at: now };
    if (cmd.op === "swipe") p.touch = { x: cmd.x1, y: cmd.y1, x2: cmd.x2, y2: cmd.y2, at: now };
    const power = p.power ?? "on";
    if (power === "off") {
      if (cmd.op === "consumer" && cmd.usage === "POWER") p.power = "locked";
      else if (cmd.op === "tap" || cmd.op === "key") p.power = p.passcode ? "locked" : "on";
    } else if (power === "locked") {
      if (cmd.op === "consumer" && cmd.usage === "POWER") p.power = "off";
      else if (cmd.op === "type") p.typed = `${p.typed ?? ""}${cmd.text}`;
      else if (cmd.op === "key" && cmd.key === "BACKSPACE") p.typed = (p.typed ?? "").slice(0, -1);
      else if (cmd.op === "key" && cmd.key === "ENTER") {
        if ((p.typed ?? "") === (p.passcode ?? "1234")) {
          p.power = "on";
          go(p.scene === "lock" ? "home" : p.scene);
        }
        p.typed = "";
      } else if (cmd.op === "swipe" && cmd.y2 < cmd.y1 - 0.2 && !p.passcode) p.power = "on";
    } else {
      const homeKey = (cmd.op === "consumer" && cmd.usage === "HOME") || (cmd.op === "key" && cmd.key === "h" && cmd.mods.includes("GUI"));
      const backKey = (cmd.op === "consumer" && cmd.usage === "BACK") || (cmd.op === "key" && cmd.key === "ESC");
      if (cmd.op === "consumer" && cmd.usage === "POWER") p.power = "locked";
      else if (homeKey) go("home");
      else if (backKey) go(({ battery: "settings", dnd: "settings", chat: "whatsapp", settings: "home", whatsapp: "home", notifications: "home" } as Record<string, Scene>)[p.scene] ?? "home");
      else if (cmd.op === "tap") {
        if (p.scene === "home") {
          const app = homeAppAt(p.platform, cmd.x, cmd.y);
          if (app === "Settings") go("settings");
          if (app === "WhatsApp") go("whatsapp");
        } else if (p.scene === "settings") {
          const row = listRowAt(p.platform, cmd.y, 200);
          if (row === 2) go("battery");
          if (row === 5) go("dnd");
        } else if (p.scene === "whatsapp" && listRowAt(p.platform, cmd.y, 220) === 0) go("chat");
      } else if (cmd.op === "swipe" && p.scene === "home" && cmd.y1 < 0.12 && cmd.y2 > cmd.y1 + 0.2) go("notifications");
      else if (cmd.op === "swipe" && p.scene === "notifications" && cmd.y2 < cmd.y1) go("home");
      else if (cmd.op === "type" && p.scene === "chat") p.typed = `${p.typed ?? ""}${cmd.text}`;
      else if (cmd.op === "key" && cmd.key === "BACKSPACE" && p.scene === "chat") p.typed = (p.typed ?? "").slice(0, -1);
      else if (cmd.op === "key" && cmd.key === "ENTER" && p.scene === "chat") p.typed = "";
    }
    if (p.power === "locked" && before !== "locked") p.typed = "";
    if (push && (p.power ?? "on") !== before) this.push(p);
  }

  private async bringStep(p: MockPhone, step: BringUpStep) {
    const h = hub(this.db, hubIdOf(p));
    h.bringUp = { phoneId: p.id, step, startedAt: h.bringUp?.startedAt ?? this.db.now() };
    this.push(p);
    await wait(this.db.bringUpStepMs);
  }
  private endBringUp(p: MockPhone) {
    hub(this.db, hubIdOf(p)).bringUp = null;
    this.push(p);
  }

  /** Types the saved code on the lock screen; counts tries (UNLOCK_MAX_ATTEMPTS = 3). */
  private typeCode(p: MockPhone): SimRefusal | null {
    if (!p.passcode) return { error: "phone_locked", detail: `${p.name} is locked and no unlock code is saved. Save one under Leave it at home, or unlock it on the phone.` };
    if ((p.unlockTries ?? 0) >= 3) return { error: "phone_locked", detail: `Too many tries with the unlock code. Unlock ${p.name} on the phone, then check the code.` };
    if (p.wrongCode) {
      p.unlockTries = (p.unlockTries ?? 0) + 1;
      return { error: "phone_locked", detail: `The unlock code didn't work on ${p.name}. Check it under Leave it at home.` };
    }
    p.unlockTries = 0;
    p.power = "on";
    p.typed = "";
    if (p.scene === "lock") p.scene = "home";
    return null;
  }

  /** The bring-up behind POST …/wake: wake the screen, unlock it, (iPhone) start sharing, check. */
  async wake(phoneId: string, unlock: boolean): Promise<SimRefusal | null> {
    const p = this.phone(phoneId);
    if (!p) return { error: "not_found", detail: "phone" };
    try {
      await this.bringStep(p, "waking");
      if (!p.online) {
        if (p.unreachable) return { error: "phone_offline", detail: `${p.name} didn't answer. Check that it is on and near Wi-Fi, then open Phonepilot on it.` };
        p.online = true;
        p.lastSeen = this.db.now();
      }
      if ((p.power ?? "on") === "off") p.power = p.passcode || p.platform === "ios" ? "locked" : "on";
      if (p.power === "locked") {
        if (!unlock) return { error: "phone_locked", detail: `${p.name} is locked.` };
        await this.bringStep(p, "unlocking");
        const refused = this.typeCode(p);
        if (refused) return refused;
      }
      if (p.platform === "ios") {
        await this.bringStep(p, "opening_app");
        if (!p.sharing || !p.shareLearned) {
          await this.bringStep(p, "starting_share");
          if (!p.shareLearned) return { error: "phone_offline", detail: `Screen sharing didn't start on ${p.name}. Start it once by hand, then press Teach.` };
          p.sharing = true;
        }
      }
      await this.bringStep(p, "checking");
      return null;
    } finally {
      this.endBringUp(p);
    }
  }

  /** POST …/unlock: type the code now. */
  async unlock(phoneId: string): Promise<SimRefusal | null> {
    const p = this.phone(phoneId);
    if (!p) return { error: "not_found", detail: "phone" };
    try {
      await this.bringStep(p, "unlocking");
      return this.typeCode(p);
    } finally {
      this.endBringUp(p);
    }
  }

  /** Whether the Clicker of this phone can keep an unlock code (fw ≥ 0.3.5). */
  canKeepCode(p: MockPhone) {
    const c = this.db.clickers.find((x) => x.id === p.clickerId);
    return !!c && clickerFeatures(c.fw).unlock === true;
  }
}
