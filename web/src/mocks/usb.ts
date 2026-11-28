// A simulated Clicker on the computer's USB port (dev server and tests): answers the serial setup commands the way
// firmware 0.3.4 and later do, and comes online in the mock backend when it gets its server settings. So the whole "Set up
// over USB" flow can be clicked through with no hardware. The dev panel picks what gets plugged in next.
import type { SerialSetupStatus, WifiNetwork } from "@phonepilot/contracts";
import { FirmwareError, type FlashProgress, type UsbFirmware } from "../flash";
import { SerialLinkError, type SetupCmd, type SetupLink, type UsbOpener } from "../serial";
import { clickerNameFrom } from "../usbSetup";
import type { MockDb } from "./db";
import type { MockHubs } from "./handlers";
import type { Simulator } from "./sim";

/**
 * What is plugged in: a brand-new Clicker, one of the account's (offline), one too old to answer, or a blank (erased)
 * one that restarts in a loop, so its USB drops a moment after the port opens and it never answers.
 */
export type UsbPlug = "new" | "known" | "old" | "blank";

/** The firmware the simulated hub has (what /firmware/manifest.json would say). */
export const SIM_LATEST_FW = "0.3.7";
/** How long a simulated install takes, before `speed`. */
export const SIM_INSTALL_MS = 3_000;

export const SIM_NETWORKS: WifiNetwork[] = [
  { ssid: "Home", rssi: -48, secure: true },
  { ssid: "Home", rssi: -60, secure: true },
  { ssid: "Cafe", rssi: -71, secure: false },
  { ssid: "Neighbour", rssi: -83, secure: true },
];
/** The password the simulated Wi-Fi takes ("wrong" or anything else under 8 characters fails). */
export const SIM_PASSWORD_OK = (pw: string, secure: boolean) => !secure || (pw.length >= 8 && pw !== "wrongpassword");

export class SimUsbClicker implements SetupLink {
  status: SerialSetupStatus | null = null;
  statusSeq = 0;
  private st: SerialSetupStatus;
  private statusFns = new Set<(s: SerialSetupStatus, seq: number) => void>();
  private lostFns = new Set<() => void>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private gone = false;
  private pairOff: ReturnType<typeof setTimeout> | null = null;
  /** Too old to speak the setup protocol: it never answers. */
  private readonly silent: boolean;

  /** `installed`: the firmware the simulator put on it (it answers like that version from then on). */
  constructor(private readonly db: MockDb, private readonly hubs: MockHubs, private readonly sim: Simulator,
    readonly plug: UsbPlug, private readonly speed = 1, installed: string | null = null) {
    const known = plug === "known" ? db.clickers[0] : undefined;
    const hex = known?.name.match(/([0-9A-F]{4})$/)?.[1] ?? "7E09";
    // A new Keyboard runs fw 0.3.7 and calls itself "Phonepilot Keyboard XXXX"; a known one is still on 0.3.4 ("Clicker-XXXX").
    const fw = installed ?? (plug === "old" ? "0.3.0" : known ? "0.3.4" : "0.3.7");
    this.silent = (plug === "old" || plug === "blank") && !installed;
    this.st = { fw, mode: "touch", wifi: known ? "failed" : "unset", server: known ? "unreachable" : "unset",
      bleConnected: false, name: fw === "0.3.7" ? `Phonepilot Keyboard ${hex}` : `Clicker-${hex}`, pairing: false,
      ...(known ? { rigId: known.id, ssid: "Old network", err: "no_ap" } : {}) };
    if (known) {
      known.online = false;
      this.hubs.pushStatus(known.id);
    }
    // No firmware: it restarts every couple of seconds, and each restart drops its built-in USB.
    if (plug === "blank" && !installed) this.later(1_200, () => this.unplug());
  }

  private later(ms: number, fn: () => void) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.gone) fn();
    }, ms * this.speed);
    this.timers.add(t);
  }

  private emit(patch: Partial<SerialSetupStatus>, drop: Array<keyof SerialSetupStatus> = []) {
    const next = { ...this.st, ...patch };
    for (const k of drop) delete next[k];
    this.st = next;
    this.status = next;
    this.statusSeq += 1;
    for (const fn of [...this.statusFns]) fn(next, this.statusSeq);
  }

  post(cmd: SetupCmd) {
    void this.send(cmd).catch(() => undefined);
  }

  async send(cmd: SetupCmd): Promise<void> {
    if (this.gone) throw new SerialLinkError("lost");
    if (this.silent) return new Promise<void>((_, reject) => this.later(1_500, () => reject(new SerialLinkError("timeout"))));
    switch (cmd.op) {
      case "status":
        this.later(80, () => this.emit({}));
        return;
      case "scan_wifi":
        return;
      case "set_wifi": {
        const net = SIM_NETWORKS.find((n) => n.ssid === cmd.ssid);
        this.later(50, () => this.emit({ wifi: "connecting", ssid: cmd.ssid }, ["err", "ip"]));
        this.later(900, () => {
          if (!net) this.emit({ wifi: "failed", err: "no_ap" });
          else if (!SIM_PASSWORD_OK(cmd.password ?? "", net.secure)) this.emit({ wifi: "failed", err: "wrong_password" });
          else this.emit({ wifi: "connected", ip: "192.168.1.42", rssi: net.rssi }, ["err"]);
        });
        return;
      }
      case "set_server": {
        this.later(50, () => this.emit({ server: "connecting", rigId: cmd.rigId }, ["err"]));
        this.later(900, () => {
          const c = this.db.clickers.find((x) => x.id === cmd.rigId);
          if (!c || (c.bridgeToken && c.bridgeToken !== cmd.bridgeToken)) return this.emit({ server: "auth_failed", err: "auth" });
          c.online = true;
          c.fw = this.st.fw;
          c.name = clickerNameFrom(this.st.name) ?? "Phonepilot Keyboard";
          c.lastSeen = this.db.now();
          this.emit({ server: "online" }, ["err"]);
          this.hubs.pushStatus(c.id);
          this.sim.changed();
        });
        return;
      }
      case "pair": {
        this.later(30, () => this.emit({ pairing: true }));
        if (this.pairOff) clearTimeout(this.pairOff);
        this.pairOff = setTimeout(() => this.emit({ pairing: false }), 120_000);
        // With autoplay the phone taps Pair a little later.
        if (this.sim.autoplay) this.later(2_500, () => this.sim.finishAttach());
        return;
      }
      case "reboot":
      case "forget":
        return;
    }
  }

  onStatus(fn: (s: SerialSetupStatus, seq: number) => void) {
    this.statusFns.add(fn);
    return () => void this.statusFns.delete(fn);
  }

  scanWifi(timeoutMs: number): Promise<WifiNetwork[]> {
    if (this.gone) return Promise.reject(new SerialLinkError("lost"));
    if (this.silent) return new Promise((_, reject) => this.later(Math.min(timeoutMs, 1_500), () => reject(new SerialLinkError("timeout"))));
    return new Promise((resolve) => this.later(700, () => resolve(SIM_NETWORKS)));
  }

  onLost(fn: () => void) {
    this.lostFns.add(fn);
    return () => void this.lostFns.delete(fn);
  }

  /** The cable is pulled. */
  unplug() {
    if (this.gone) return;
    this.gone = true;
    this.stopTimers();
    for (const fn of [...this.lostFns]) fn();
  }

  /** Closed or unplugged: the port is free (the firmware installer needs that). */
  get released() {
    return this.gone;
  }

  async close() {
    this.gone = true;
    this.stopTimers();
    this.statusFns.clear();
    this.lostFns.clear();
  }

  private stopTimers() {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    if (this.pairOff) clearTimeout(this.pairOff);
  }
}

/** The simulator's USB port: what gets plugged in next, and the Clicker on it now. */
export class SimUsbPort {
  plug: UsbPlug = "new";
  current: SimUsbClicker | null = null;
  /** The firmware a simulated install put on the Keyboard now plugged in (null: what it came with). */
  installed: string | null = null;
  /** The next install fails (the panel's "make the next install fail"). */
  failNextInstall = false;
  /** Installs so far, and whether the setup link was closed when each began (tests). */
  installs: Array<{ linkClosed: boolean }> = [];
  constructor(private readonly db: MockDb, private readonly hubs: MockHubs, private readonly sim: Simulator, private readonly speed = 1) {}

  open = async (): Promise<SetupLink> => {
    this.current = new SimUsbClicker(this.db, this.hubs, this.sim, this.plug, this.speed, this.installed);
    this.sim.changed();
    return this.current;
  };

  /** Installs SIM_LATEST_FW over ~3 seconds, the way the real installer reports it; the port must be free. */
  private install = async (onProgress: (p: FlashProgress) => void): Promise<void> => {
    const linkClosed = !this.current || this.current.released;
    this.installs.push({ linkClosed });
    if (!linkClosed) throw new FirmwareError("failed", new Error("port busy"));
    const plugged = this.current;
    const tick = (ms: number) => new Promise((r) => setTimeout(r, ms * this.speed));
    onProgress({ phase: "connecting", pct: 0 });
    await tick(400);
    if (this.failNextInstall) {
      this.failNextInstall = false;
      throw new FirmwareError("failed", new Error("simulated"));
    }
    const steps = 20;
    for (let i = 0; i <= steps; i++) {
      if (this.current !== plugged) throw new FirmwareError("failed", new Error("unplugged"));
      onProgress({ phase: "writing", pct: Math.min(99, Math.round((i / steps) * 100)) });
      await tick((SIM_INSTALL_MS - 800) / steps);
    }
    onProgress({ phase: "restarting", pct: 100 });
    this.installed = SIM_LATEST_FW;
    this.sim.changed();
  };

  /** The Keyboard is back after its restart: the same port, opened again. */
  private reopen = async (): Promise<SetupLink> => {
    await new Promise((r) => setTimeout(r, 400 * this.speed));
    return this.open();
  };

  /** What the hub has and how to install it, like flash.ts webFirmware. */
  readonly firmware: UsbFirmware = {
    latest: async () => ({ version: SIM_LATEST_FW }),
    // The simulated port list has one entry: what the panel says is plugged in.
    pick: async () => undefined,
    install: (onProgress) => this.install(onProgress),
    reopen: () => this.reopen(),
  };

  /** For setUsbOpener: the simulated port and its firmware. */
  readonly opener: UsbOpener = { open: () => this.open(), firmware: this.firmware };

  setPlug(p: UsbPlug) {
    this.plug = p;
    this.installed = null;
    this.sim.changed();
  }

  unplug() {
    this.current?.unplug();
    this.current = null;
    this.sim.changed();
  }
}
