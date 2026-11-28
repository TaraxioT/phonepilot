// Set up a Clicker over USB from the computer ("either side", 2026-11-25). Pure: no React. It walks the same steps
// PhoneBridge walks over Bluetooth (apps/android … AttachFlow), with the same words, and reports the two steps the
// computer can do (clicker_wifi, clicker_online) so the phone and the computer show one checklist. The Bluetooth
// link itself only exists on the phone, so the last step is always one tap there.
import type {
  AppBridgeTokenResponse,
  AppNewClickerResponse,
  ClickerListResponse,
  PhoneSummary,
  SerialSetupStatus,
  SetupStepState,
  WebSetupProgressRequest,
  WifiNetwork,
} from "@phonepilot/contracts";
import { clickerIdFromName } from "@phonepilot/contracts";
import { errorCode } from "./api";
import { errorText } from "./errors";
import { SerialLinkError, type SetupLink, UsbCancelled } from "./serial";

export type UsbApi = {
  clickers(): Promise<ClickerListResponse>;
  attach(phoneId: string, clickerId: string): Promise<PhoneSummary>;
  newClicker(phoneId: string): Promise<AppNewClickerResponse>;
  bridgeToken(phoneId: string): Promise<AppBridgeTokenResponse>;
  setupProgress(phoneId: string, body: WebSetupProgressRequest): Promise<void>;
  phone(phoneId: string): Promise<PhoneSummary>;
};

export type UsbDeps = {
  phoneId: string;
  api: UsbApi;
  /** Asks for the port and opens it (call from a click). Throws UsbCancelled when the person picked nothing. */
  open: () => Promise<SetupLink>;
  /** The phone as the live socket last pushed it, if the page has it. */
  livePhone?: () => PhoneSummary | undefined;
  /** The origin for set_server when the Clicker already exists (the same one AppNewClickerResponse gives). */
  origin?: string;
  /** Something changed on the server (attached, new Clicker): refetch phones and Clickers. */
  onChanged?: () => void;
  timing?: Partial<UsbTiming>;
  now?: () => number;
};

export type UsbTiming = {
  /** How often `status` is sent while waiting for the first answer, and for how long in all. */
  helloEveryMs: number; helloMs: number;
  scanMs: number; wifiJoinMs: number; onlineMs: number; serverSeesMs: number; pollMs: number;
  /** How long a Clicker that has just started may take to join its saved Wi-Fi and reach Phonepilot before we ask anything. */
  settleMs: number;
  /** set_server is the longest line; the Clicker reads it between other work, so it gets longer than the default. */
  sendServerMs: number;
};
export const USB_TIMING: UsbTiming = {
  helloEveryMs: 1_000, helloMs: 10_000, scanMs: 15_000, wifiJoinMs: 45_000, onlineMs: 45_000, serverSeesMs: 20_000, pollMs: 1_000,
  settleMs: 30_000, sendServerMs: 15_000,
};

/** Pairing mode lasts this long after `pair` (firmware F-50). */
export const PAIRING_MS = 120_000;

export type WifiAsk = { networks: WifiNetwork[] | null; error: string | null; joining: string | null };

export type UsbStage =
  | { k: "idle" }
  | { k: "choosing" }
  | { k: "connecting" }
  | { k: "working"; line: string }
  | { k: "wifi"; ask: WifiAsk }
  | { k: "phone" }
  | { k: "no_answer" }
  | { k: "lost" }
  | { k: "failed"; message: string };

export type LocalStep = { state: SetupStepState; detail?: string; at: number };

export type UsbState = {
  stage: UsbStage;
  /** "Phonepilot Keyboard F429" once the Clicker has answered. */
  name: string | null;
  /** The Clicker this phone is set up with (known or new), once decided. */
  clickerId: string | null;
  /** What the computer did on its two steps, newest first in time (merged with the phone's reports by the UI). */
  local: Partial<Record<"clicker_wifi" | "clicker_online", LocalStep>>;
  /** Pairing mode was turned on at this time (null: not by us, or it failed). */
  pairingSince: number | null;
  /** The Clicker's own word on pairing mode, when it says. */
  pairing: boolean | null;
};

// ── Words (the phone's own, apps/android/core … SetupMessages.kt WifiList.explain and PhoneSetup.kt StepWords) ─────
export const WORDS = {
  cantReach: "The Phonepilot Keyboard can't reach Phonepilot. Check the Wi-Fi.",
  notAccepted: "Phonepilot didn't accept the Phonepilot Keyboard. Try again.",
  notSeen: "The Phonepilot Keyboard is online, but Phonepilot doesn't see it yet. Try again.",
  busy: "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish.",
  connecting: "The Phonepilot Keyboard is connecting to Phonepilot…",
  needsUpdate: (phone: string) =>
    `The Phonepilot Keyboard didn't answer. If it has two USB sockets, try the other one. If it still doesn't answer, it needs an update before a computer can set it up: finish on the phone instead. Open Phonepilot on ${phone} and tap Attach Phonepilot Keyboard.`,
  starting: "The Phonepilot Keyboard is starting…",
  unplugged: "The Phonepilot Keyboard was unplugged. Plug it in again, then connect again.",
  cantOpen: "Couldn't connect to the Phonepilot Keyboard over USB. Close other tabs or apps that use it, then try again.",
  noAnswer: "The Phonepilot Keyboard stopped answering. Check the cable, then try again.",
  scanFailed: "The Phonepilot Keyboard didn't find any networks. Move it closer to the Wi-Fi and scan again.",
  joinTimeout: (s: number) => `The Phonepilot Keyboard didn't join in ${s} seconds. Check the password, and that the network is 2.4 GHz.`,
};

/** Plain words for the firmware's `err` codes (WifiList.explain, word for word). */
export function explainWifi(err: string | undefined | null): string {
  switch (err ?? null) {
    case null: return "The Phonepilot Keyboard couldn't join. Check the password and try again.";
    case "wrong_password": return "Wrong Wi-Fi password. Check it and try again.";
    case "no_ap": return "The Phonepilot Keyboard can't find that network. Keep it in range, and use a 2.4 GHz network.";
    case "timeout": return "The Phonepilot Keyboard couldn't join in 30 seconds. Check the password, and that the network is 2.4 GHz.";
    case "assoc_failed": return "The network refused the Phonepilot Keyboard. Check the password, and that the network is 2.4 GHz with WPA2.";
    case "auth_failed": case "auth": return "Phonepilot didn't accept the Phonepilot Keyboard. Try again.";
    case "dns": return "The Phonepilot Keyboard can't find Phonepilot on this network. Check that the Wi-Fi has internet.";
    case "tls": return "The Phonepilot Keyboard couldn't make a secure connection to Phonepilot. Check that the Wi-Fi has internet.";
  }
  const e = err!;
  return e.startsWith("wifi_") ? `The Phonepilot Keyboard couldn't join (Wi-Fi error ${e.slice(5)}). Check the password and try again.`
    : `The Phonepilot Keyboard couldn't join: ${e.replaceAll("_", " ")}. Try again.`;
}

/** "Phonepilot Keyboard F429" (fw ≥ 0.3.7), "Tappet Keyboard F429" (0.3.6) or "Clicker-F429" (before) → "Phonepilot Keyboard
 * F429" (cloud nameFromHello); other names as they are. */
export function clickerNameFrom(name: string | undefined | null): string | null {
  if (!name) return null;
  const id = clickerIdFromName(name);
  return id ? `Phonepilot Keyboard ${id}` : name.trim() || null;
}

/** Strongest first, one per name, hidden names dropped (WifiList.tidy). */
export function tidyNetworks(list: WifiNetwork[]): WifiNetwork[] {
  const seen = new Set<string>();
  return [...list].filter((n) => n.ssid.trim()).sort((a, b) => b.rssi - a.rssi).filter((n) => !seen.has(n.ssid) && !!seen.add(n.ssid));
}

/** Whether Join can be pressed (WifiList.canJoin): a secure network needs 8+ characters; a typed one, none or 8+. */
export function canJoin(ssid: string, password: string, secure: boolean, other: boolean): boolean {
  const n = new TextEncoder().encode(ssid.trim()).length;
  if (n === 0 || n > 32 || password.length > 63) return false;
  if (other) return password.length === 0 || password.length >= 8;
  return secure ? password.length >= 8 : true;
}

/** The flow ended because the link went or the sheet closed: nothing more to show from this run. */
class Stopped extends Error {
  constructor(readonly why: "lost" | "closed") {
    super(why);
  }
}
/** A step failed with a sentence to show; "Try again" starts from the Clicker's status again. */
class StepFailed extends Error {
  constructor(readonly step: "clicker_wifi" | "clicker_online" | null, readonly sentence: string) {
    super(sentence);
  }
}

type WifiAnswer = { kind: "join"; ssid: string; password: string } | { kind: "rescan" };

export class UsbSetup {
  private state: UsbState = { stage: { k: "idle" }, name: null, clickerId: null, local: {}, pairingSince: null, pairing: null };
  private fns = new Set<() => void>();
  private link: SetupLink | null = null;
  private offLost: (() => void) | null = null;
  private offStatus: (() => void) | null = null;
  private wifiAnswer: ((a: WifiAnswer) => void) | null = null;
  private stopWaits = new Set<(e: Error) => void>();
  private closed = false;
  private runId = 0;
  private readonly t: UsbTiming;
  private readonly now: () => number;

  constructor(private readonly deps: UsbDeps) {
    this.t = { ...USB_TIMING, ...deps.timing };
    this.now = deps.now ?? (() => Date.now());
  }

  // ── for the UI ──
  get(): UsbState {
    return this.state;
  }
  subscribe(fn: () => void) {
    this.fns.add(fn);
    return () => void this.fns.delete(fn);
  }

  /** Connect (asks for the port) and run. Also "Connect again" after the cable was pulled. Call from a click. */
  async start(): Promise<void> {
    if (this.closed) return;
    await this.dropLink();
    const run = ++this.runId;
    this.set({ stage: { k: "choosing" }, pairingSince: null, pairing: null });
    let link: SetupLink;
    try {
      link = await this.deps.open();
    } catch (e) {
      if (run !== this.runId || this.closed) return;
      this.set({ stage: e instanceof UsbCancelled ? { k: "idle" } : { k: "failed", message: WORDS.cantOpen } });
      return;
    }
    if (run !== this.runId || this.closed) {
      void link.close();
      return;
    }
    this.link = link;
    this.offLost = link.onLost(() => {
      if (this.link !== link) return;
      this.halt(new Stopped("lost"));
      this.set({ stage: { k: "lost" } });
    });
    this.offStatus = link.onStatus((s) => {
      if (s.pairing !== undefined && s.pairing !== this.state.pairing) this.set({ pairing: s.pairing });
    });
    this.set({ stage: { k: "connecting" } });
    await this.guard(run, async () => {
      const st = await this.hello(link);
      if (!st) {
        this.set({ stage: { k: "no_answer" } });
        await this.dropLink();
        return;
      }
      await this.walk(link, st);
    });
  }

  /** "Try again" after a failed step: read the Clicker's status again and carry on from there. */
  async retry(): Promise<void> {
    const link = this.link;
    if (!link || this.closed) return this.start();
    const run = ++this.runId;
    this.set({ stage: { k: "connecting" } });
    await this.guard(run, async () => {
      const st = await this.hello(link);
      if (!st) {
        this.set({ stage: { k: "failed", message: WORDS.noAnswer } });
        return;
      }
      await this.walk(link, st);
    });
  }

  joinWifi(ssid: string, password: string) {
    this.wifiAnswer?.({ kind: "join", ssid: ssid.trim(), password });
  }
  rescan() {
    this.wifiAnswer?.({ kind: "rescan" });
  }

  /** "Turn on pairing mode again" (and the first time, at the phone step). A refusal changes nothing. */
  async pairAgain(): Promise<void> {
    const link = this.link;
    if (!link) return;
    try {
      await link.send({ op: "pair" });
      this.set({ pairingSince: this.now(), pairing: true });
    } catch {
      // an older Clicker or a busy one: the person can still press its button once
    }
  }

  /** The sheet closed: stop waiting, release the port. */
  async close(): Promise<void> {
    this.closed = true;
    this.runId++;
    this.halt(new Stopped("closed"));
    await this.dropLink();
    this.fns.clear();
  }

  // ── the steps ──
  private async guard(run: number, body: () => Promise<void>) {
    try {
      await body();
    } catch (e) {
      if (run !== this.runId || this.closed) return;
      if (e instanceof Stopped) return; // lost: the stage was set by the onLost handler
      if (e instanceof StepFailed) {
        if (e.step) this.report(e.step, "failed", e.sentence);
        this.set({ stage: { k: "failed", message: e.sentence } });
        return;
      }
      if (e instanceof SerialLinkError && (e.kind === "lost" || e.kind === "closed")) return;
      if (e instanceof SerialLinkError) {
        this.set({ stage: { k: "failed", message: WORDS.noAnswer } });
        return;
      }
      this.set({ stage: { k: "failed", message: errorCode(e) === "busy" ? WORDS.busy : errorText(e) } });
    }
  }

  /** Sends `status` every second until a `setup-status` arrives. The port opening may have restarted the Clicker. */
  private async hello(link: SetupLink): Promise<SerialSetupStatus | null> {
    const since = link.statusSeq;
    link.post({ op: "status" });
    const every = setInterval(() => link.post({ op: "status" }), this.t.helloEveryMs);
    try {
      return await this.waitStatus(link, () => true, this.t.helloMs, since);
    } finally {
      clearInterval(every);
    }
  }

  /**
   * Plugging the Clicker in starts it, so the first status often says "connecting": it is joining the Wi-Fi it already
   * has, or reaching Phonepilot with the key it already has. Wait for that to settle before deciding what it needs, or a
   * Clicker that is fine would be asked for Wi-Fi and given a new key for nothing.
   */
  private async settled(link: SetupLink, st: SerialSetupStatus): Promise<SerialSetupStatus> {
    const busy = (x: SerialSetupStatus) => x.wifi === "connecting" || (x.wifi === "connected" && x.server === "connecting");
    if (!busy(st)) return st;
    this.set({ stage: { k: "working", line: WORDS.starting } });
    return (await this.waitStatus(link, (x) => !busy(x), this.t.settleMs, -1)) ?? link.status ?? st;
  }

  private async walk(link: SetupLink, first: SerialSetupStatus) {
    const { api, phoneId } = this.deps;
    this.set({ name: clickerNameFrom(first.name) ?? this.state.name ?? "Phonepilot Keyboard", ...(first.pairing !== undefined ? { pairing: first.pairing } : {}) });
    const st = await this.settled(link, first);
    this.set({ stage: { k: "working", line: "Checking your Phonepilot Keyboards…" } });
    const { clickers } = await api.clickers();
    const known = st.rigId ? clickers.find((c) => c.id === st.rigId) : undefined;

    if (known) {
      this.set({ clickerId: known.id, name: clickerNameFrom(st.name) ?? known.name });
      const phone = this.deps.livePhone?.() ?? (await api.phone(phoneId));
      if (phone.clicker.id !== known.id || phone.clicker.state === "elsewhere") {
        this.set({ stage: { k: "working", line: `Attaching ${this.state.name} to ${phone.name}…` } });
        await api.attach(phoneId, known.id);
        this.deps.onChanged?.();
      }
      if (st.server === "online") {
        // Online already: nothing to set up here (Android BLUETOOTH_ONLY marks these "Not needed").
        this.report("clicker_wifi", "skipped");
        this.report("clicker_online", "done");
      } else {
        await this.wifiIfNeeded(link);
        this.set({ stage: { k: "working", line: WORDS.connecting } });
        // A new key only when the Clicker has none or Phonepilot refused it. One that is still connecting (it has just
        // joined Wi-Fi) or can't reach Phonepilot keeps its key: wait, and give it a new one only if that doesn't work.
        const now = link.status ?? st;
        if (now.server === "unset" || now.server === "auth_failed") {
          const { bridgeToken } = await api.bridgeToken(phoneId);
          await this.online(link, known.id, () => this.sendServer(link, this.deps.origin ?? location.origin, known.id, bridgeToken));
        } else {
          await this.online(link, known.id, null);
        }
      }
    } else {
      // Brand-new here (no rigId, or one from another account): Wi-Fi first, so an abandoned attempt leaves nothing.
      await this.wifiIfNeeded(link);
      this.set({ stage: { k: "working", line: WORDS.connecting } });
      const nc = await api.newClicker(phoneId);
      this.set({ clickerId: nc.clickerId });
      this.deps.onChanged?.();
      await this.online(link, nc.clickerId, () => this.sendServer(link, nc.origin, nc.clickerId, nc.bridgeToken));
    }

    this.set({ stage: { k: "phone" } });
    await this.pairAgain();
  }

  private async wifiIfNeeded(link: SetupLink) {
    const st = link.status;
    if (st?.wifi === "connected") {
      this.report("clicker_wifi", "done", st.ssid);
      return;
    }
    this.report("clicker_wifi", "active");
    let error: string | null = null;
    let nets: WifiNetwork[] | null = null;
    for (;;) {
      if (!nets) {
        this.set({ stage: { k: "wifi", ask: { networks: null, error, joining: null } } });
        try {
          nets = tidyNetworks(await link.scanWifi(this.t.scanMs));
        } catch (e) {
          if (e instanceof SerialLinkError && (e.kind === "lost" || e.kind === "closed")) throw new Stopped(e.kind);
          nets = [];
        }
        if (!nets.length && !error) error = WORDS.scanFailed;
      }
      this.set({ stage: { k: "wifi", ask: { networks: nets, error, joining: null } } });
      const answer = await this.askWifi();
      if (answer.kind === "rescan") {
        nets = null;
        error = null;
        continue;
      }
      this.set({ stage: { k: "wifi", ask: { networks: nets, error: null, joining: answer.ssid } } });
      this.report("clicker_wifi", "active");
      const since = link.statusSeq;
      try {
        await link.send({ op: "set_wifi", ssid: answer.ssid, password: answer.password });
      } catch (e) {
        if (e instanceof SerialLinkError && (e.kind === "lost" || e.kind === "closed")) throw new Stopped(e.kind);
        error = explainWifi(null);
        this.report("clicker_wifi", "failed", error);
        continue;
      }
      const s = await this.waitStatus(link, (x) =>
        (x.wifi === "connected" && (!x.ssid || x.ssid === answer.ssid)) || x.wifi === "failed", this.t.wifiJoinMs, since);
      if (s?.wifi === "connected") {
        this.report("clicker_wifi", "done", answer.ssid);
        return;
      }
      error = s ? explainWifi(s.err) : WORDS.joinTimeout(Math.round(this.t.wifiJoinMs / 1000));
      this.report("clicker_wifi", "failed", error);
    }
  }

  private askWifi(): Promise<WifiAnswer> {
    return new Promise<WifiAnswer>((resolve, reject) => {
      const stop = (e: Error) => {
        this.wifiAnswer = null;
        reject(e);
      };
      this.stopWaits.add(stop);
      this.wifiAnswer = (a) => {
        this.stopWaits.delete(stop);
        this.wifiAnswer = null;
        resolve(a);
      };
    });
  }

  private async sendServer(link: SetupLink, origin: string, rigId: string, bridgeToken: string) {
    try {
      await link.send({ op: "set_server", origin, rigId, bridgeToken }, this.t.sendServerMs);
    } catch (e) {
      if (e instanceof SerialLinkError && (e.kind === "lost" || e.kind === "closed")) throw new Stopped(e.kind);
      throw new StepFailed("clicker_online", WORDS.cantReach);
    }
  }

  /** Waits for the Clicker to be online, then for Phonepilot to see it. Rotates the key once if it was refused. */
  /**
   * `sendFirst` null = the Clicker already has a key and is trying it: watch from its current status, and give it a new
   * key (once) only if it is refused or never gets there.
   */
  private async online(link: SetupLink, clickerId: string, sendFirst: (() => Promise<void>) | null) {
    this.report("clicker_online", "active");
    let since = sendFirst ? link.statusSeq : -1;
    if (sendFirst) await sendFirst();
    let rotated = false;
    let sent = sendFirst !== null;
    for (;;) {
      const s = await this.waitStatus(link, (x) => x.server === "online" || x.server === "auth_failed", this.t.onlineMs, since);
      if (s?.server === "online") break;
      if (s?.server === "auth_failed" || (!s && !sent)) {
        if (rotated) throw new StepFailed("clicker_online", WORDS.notAccepted);
        rotated = true;
        sent = true;
        const { bridgeToken } = await this.deps.api.bridgeToken(this.deps.phoneId);
        since = link.statusSeq;
        await this.sendServer(link, this.deps.origin ?? location.origin, clickerId, bridgeToken);
        continue;
      }
      const last = link.status;
      throw new StepFailed("clicker_online", last?.server === "unreachable" && (last.err === "dns" || last.err === "tls")
        ? explainWifi(last.err) : WORDS.cantReach);
    }
    const seen = await this.serverSees(clickerId);
    if (!seen) throw new StepFailed("clicker_online", WORDS.notSeen);
    this.report("clicker_online", "done");
    this.deps.onChanged?.();
  }

  private async serverSees(clickerId: string): Promise<boolean> {
    const until = this.now() + this.t.serverSeesMs;
    for (;;) {
      const live = this.deps.livePhone?.();
      if (live?.clicker.id === clickerId && live.clicker.online) return true;
      try {
        const p = await this.deps.api.phone(this.deps.phoneId);
        if (p.clicker.id === clickerId && p.clicker.online) return true;
      } catch {
        // try again
      }
      if (this.now() >= until) return false;
      await this.sleep(this.t.pollMs);
    }
  }

  // ── plumbing ──
  /** The next status (after `since`) that matches, or null after `ms`. Rejects when the link goes or the sheet closes. */
  private waitStatus(link: SetupLink, pred: (s: SerialSetupStatus) => boolean, ms: number, since: number): Promise<SerialSetupStatus | null> {
    if (link.status && link.statusSeq > since && pred(link.status)) return Promise.resolve(link.status);
    const stopWaits = this.stopWaits;
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let off = () => {};
      const finish = (fn: () => void) => {
        clearTimeout(timer);
        off();
        stopWaits.delete(stop);
        fn();
      };
      const stop = (e: Error) => finish(() => reject(e));
      stopWaits.add(stop);
      off = link.onStatus((s, seq) => {
        if (seq > since && pred(s)) finish(() => resolve(s));
      });
      timer = setTimeout(() => finish(() => resolve(null)), ms);
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const stop = (e: Error) => {
        clearTimeout(timer);
        reject(e);
      };
      const timer = setTimeout(() => {
        this.stopWaits.delete(stop);
        resolve();
      }, ms);
      this.stopWaits.add(stop);
    });
  }

  private halt(e: Error) {
    const waits = [...this.stopWaits];
    this.stopWaits.clear();
    for (const w of waits) w(e);
  }

  private async dropLink() {
    const link = this.link;
    this.link = null;
    this.offLost?.();
    this.offStatus?.();
    this.offLost = this.offStatus = null;
    if (link) await link.close().catch(() => undefined);
  }

  private report(step: "clicker_wifi" | "clicker_online", state: SetupStepState, detail?: string) {
    const d = detail?.slice(0, 200);
    this.set({ local: { ...this.state.local, [step]: { state, at: this.now(), ...(d ? { detail: d } : {}) } } });
    void this.deps.api.setupProgress(this.deps.phoneId, { step, state, ...(d ? { detail: d } : {}) }).catch(() => undefined);
  }

  private set(patch: Partial<UsbState>) {
    if (this.closed && patch.stage) return;
    this.state = { ...this.state, ...patch };
    for (const fn of [...this.fns]) fn();
  }
}
