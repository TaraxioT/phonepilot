// Installing or updating a Phonepilot Keyboard's firmware on its own, apart from setting it up: pick the port, flash,
// done. It never speaks the setup line protocol, so a Keyboard that is blank, erased or restarting in a loop (its USB
// dropping every couple of seconds) can still be installed: esptool-js resets it into its ROM bootloader, which also
// stops the loop. Pure: no React. "Set up over USB" (usbSetup.ts) uses the same runInstall and words for its update
// offer and for installing after a Keyboard didn't answer.
import { FirmwareError, type FlashPhase, type FlashProgress, type UsbFirmware } from "./flash";
import { UsbCancelled } from "./serial";

export const FIRMWARE_WORDS = {
  intro: (version: string) =>
    `Plug the Phonepilot Keyboard into this computer with a USB cable, then choose it in the list your browser shows. This installs Phonepilot firmware ${version}.`,
  keeps: "A Keyboard that's already set up keeps its Wi-Fi, its unlock codes and the phones it knows. You don't need a phone for this.",
  none: "Phonepilot has no firmware to install right now. Try again later.",
  checking: "Checking which firmware Phonepilot has…",
  choosing: "Choose the Phonepilot Keyboard in the list your browser shows.",
  cancelled: "No Phonepilot Keyboard was chosen.",
  phase: { connecting: "Getting the Phonepilot Keyboard ready…", writing: "Installing the firmware…", restarting: "The Phonepilot Keyboard is restarting…" } as Record<FlashPhase, string>,
  keepPlugged: "Keep it plugged in and keep this page open.",
  done: (version: string | null) => (version ? `Firmware ${version} installed.` : "Firmware installed."),
  doneLine: "The Phonepilot Keyboard restarted with it. Set it up next: put it on Wi-Fi and attach it to a phone.",
  failed: "The firmware couldn't be installed. Unplug the Phonepilot Keyboard, hold its BOOT button while you plug it back in, then try again.",
  connect: "The Phonepilot Keyboard didn't let the firmware in. If it keeps restarting, unplug it, hold its BOOT button while you plug it back in, then try again.",
  notS3: "This isn't a Phonepilot Keyboard: Phonepilot firmware needs an ESP32-S3. Check what's plugged in, then try again.",
  badDownload: "The firmware didn't download properly. Try again.",
  cantOpen: "Couldn't reach the Phonepilot Keyboard over USB. Close other tabs or apps that use it. If it keeps restarting, unplug it, hold its BOOT button while you plug it back in, then try again.",
};

/** The sentence for a failed install. */
export function installFailure(e: unknown): string {
  const kind = e instanceof FirmwareError ? e.kind : "failed";
  switch (kind) {
    case "not_s3": return FIRMWARE_WORDS.notS3;
    case "bad_image": return FIRMWARE_WORDS.badDownload;
    case "connect": return FIRMWARE_WORDS.connect;
    case "no_firmware": return FIRMWARE_WORDS.none;
    default: return FIRMWARE_WORDS.failed;
  }
}

/** Runs the install with whole percentages from 0 to 100 (both flows report progress through this). */
export function runInstall(fw: UsbFirmware, onProgress: (p: FlashProgress) => void): Promise<void> {
  return fw.install((p) => onProgress({ phase: p.phase, pct: Math.max(0, Math.min(100, Math.round(p.pct))) }));
}

export type FirmwareStage =
  | { k: "idle" }
  | { k: "choosing" }
  | { k: "installing"; phase: FlashPhase; pct: number }
  | { k: "done"; version: string | null }
  | { k: "failed"; message: string }
  | { k: "cancelled" };

export type FirmwareState = {
  stage: FirmwareStage;
  /** The version Phonepilot has: undefined while asking, null when it has none. */
  latest: string | null | undefined;
};

export class FirmwareInstall {
  private state: FirmwareState = { stage: { k: "idle" }, latest: undefined };
  private fns = new Set<() => void>();
  private runId = 0;
  private closed = false;

  constructor(private readonly fw: UsbFirmware | null) {
    if (!fw) this.state = { ...this.state, latest: null };
    else {
      fw.latest().then((v) => this.set({ latest: v?.version ?? null }), () => this.set({ latest: null }));
    }
  }

  get(): FirmwareState {
    return this.state;
  }
  subscribe(fn: () => void) {
    this.fns.add(fn);
    return () => void this.fns.delete(fn);
  }

  /** Whether an install is under way (the port is in use; don't start another). */
  get busy() {
    const k = this.state.stage.k;
    return k === "choosing" || k === "installing";
  }

  /** "Choose the Phonepilot Keyboard" (and Try again): asks for the port, then installs. Call it from a click. */
  async start(): Promise<void> {
    const fw = this.fw;
    if (!fw || this.closed || this.busy) return;
    const run = ++this.runId;
    const live = () => run === this.runId && !this.closed;
    this.set({ stage: { k: "choosing" } });
    try {
      await fw.pick();
    } catch (e) {
      if (live()) this.set({ stage: e instanceof UsbCancelled ? { k: "cancelled" } : { k: "failed", message: FIRMWARE_WORDS.cantOpen } });
      return;
    }
    if (!live()) return;
    this.set({ stage: { k: "installing", phase: "connecting", pct: 0 } });
    try {
      await runInstall(fw, (p) => {
        if (live()) this.set({ stage: { k: "installing", ...p } });
      });
    } catch (e) {
      if (live()) this.set({ stage: { k: "failed", message: installFailure(e) } });
      return;
    }
    if (!live()) return;
    let version = this.state.latest ?? null;
    if (!version) version = (await fw.latest().catch(() => null))?.version ?? null;
    if (live()) this.set({ stage: { k: "done", version } });
  }

  /** The sheet closed. An install already writing carries on to the end by itself. */
  close() {
    this.closed = true;
    this.runId++;
    this.fns.clear();
  }

  private set(patch: Partial<FirmwareState>) {
    if (this.closed) return;
    this.state = { ...this.state, ...patch };
    for (const fn of [...this.fns]) fn();
  }
}
