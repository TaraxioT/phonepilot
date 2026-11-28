// Installing Phonepilot firmware on a Phonepilot Keyboard (an ESP32-S3) from this page, over the same USB port as
// "Set up over USB": no PlatformIO, no Python. The hub serves /firmware/manifest.json and the images next to it
// (cli/scripts/firmware-images.mjs builds them). esptool-js is loaded only when an install starts, so it stays out of
// the main bundle.
//
// The parts are the bootloader, the partition table, boot_app0 and the app. None of them touches the settings area
// (NVS at 0x9000), and nothing is erased first, so an update keeps Wi-Fi, the hub key, Bluetooth bonds and unlock codes.
import { z } from "zod";
import { findUsbPort, pickUsbPort, reopenUsb, type SerialPortLike, type SetupLink, usbFirmwareOverride, usbPort, webSerial } from "./serial";

// ── The manifest ──────────────────────────────────────────────────────────────────────────────────────────────────
/** A path under /firmware/: plain segments only (no "..", no leading "/", no scheme). */
const PartFile = z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/).refine((f) => !f.split("/").includes(".."));

const FirmwarePart = z.object({
  file: PartFile,
  offset: z.number().int().min(0),
  sha256: z.string().regex(/^[0-9a-fA-F]{64}$/),
});

const FirmwareBoard = z.object({
  name: z.string(),
  flashSize: z.string(),
  parts: z.array(FirmwarePart).min(1),
});

export const FirmwareManifest = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  flashMode: z.enum(["qio", "qout", "dio", "dout"]),
  flashFreq: z.enum(["80m", "60m", "48m", "40m", "30m", "26m", "24m", "20m", "16m", "15m", "12m"]),
  boards: z.record(z.string(), FirmwareBoard).refine((b) => !!b.s3_4mb || !!b.s3, "no ESP32-S3 images"),
});
export type FirmwareManifest = z.infer<typeof FirmwareManifest>;
export type FirmwareBoard = z.infer<typeof FirmwareBoard>;

/** Where the hub serves the firmware: same origin, behind the same sign-in. */
export const FIRMWARE_BASE = "/firmware/";

/**
 * The hub's firmware manifest, or null when there is none. A missing file can come back as the app's index.html
 * (200, text/html), so anything that isn't JSON of the right shape counts as "no firmware".
 */
export async function fetchFirmwareManifest(fetchFn: typeof fetch = fetch, base = FIRMWARE_BASE): Promise<FirmwareManifest | null> {
  try {
    const res = await fetchFn(`${base}manifest.json`, { cache: "no-cache", credentials: "same-origin" });
    if (!res.ok) return null;
    const text = await res.text();
    const parsed = FirmwareManifest.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Which image fits the flash: 16 MB or more takes `s3`; anything smaller or unknown takes `s3_4mb` (fits 4 MB and up). */
export function boardFor(manifest: FirmwareManifest, detectedFlashSize: string | undefined): { key: string; board: FirmwareBoard } | null {
  const mb = flashMegabytes(detectedFlashSize);
  const order = mb !== null && mb >= 16 ? ["s3", "s3_4mb"] : ["s3_4mb"];
  for (const key of order) {
    const board = manifest.boards[key];
    if (board) return { key, board };
  }
  return null;
}

/** "16MB" → 16, "512KB" → 0.5, "4MB-c1" → 4; null when it isn't a size. */
function flashMegabytes(size: string | undefined): number | null {
  const m = size?.trim().match(/^(\d+)\s*(KB|MB)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2]!.toUpperCase() === "KB" ? n / 1024 : n;
}

/** Whether version `a` is older than `b` ("x.y.z"; extra text after the numbers is ignored). False when either isn't one. */
export function olderThan(a: string, b: string): boolean {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return false;
  for (let i = 0; i < 3; i++) {
    if (pa[i]! !== pb[i]!) return pa[i]! < pb[i]!;
  }
  return false;
}

function parseVersion(v: string): [number, number, number] | null {
  const m = v.trim().replace(/^v/i, "").match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// ── Installing ────────────────────────────────────────────────────────────────────────────────────────────────────
export type FlashPhase = "connecting" | "writing" | "restarting";
export type FlashProgress = { phase: FlashPhase; pct: number };

/**
 * Why an install failed: not an ESP32-S3, an image that didn't match its checksum, its ROM bootloader never answered
 * (`connect`: nothing was written), or anything else on the way.
 */
export class FirmwareError extends Error {
  constructor(readonly kind: "not_s3" | "bad_image" | "no_firmware" | "connect" | "failed", readonly why?: unknown) {
    super(kind);
    this.name = "FirmwareError";
  }
}

/** What the USB setup flow needs to update a Keyboard. The simulator supplies its own (serial.ts setUsbOpener). */
export type UsbFirmware = {
  /** The version the hub has, or null when it has none. */
  latest(): Promise<{ version: string } | null>;
  /**
   * Asks the person for the Keyboard's port without opening it (the install on its own, no setup link). Call it
   * straight from a click. Throws UsbCancelled when nothing was picked.
   */
  pick(): Promise<void>;
  /** Installs it over the port the setup link used (closed first). Throws FirmwareError. */
  install(onProgress: (p: FlashProgress) => void): Promise<void>;
  /** After the restart: the setup link again, on the same port. */
  reopen(): Promise<SetupLink>;
};

export const FLASH_BAUD = 460_800;
export const ROM_BAUD = 115_200;
const ESPRESSIF_VID = 0x303a;
const USB_JTAG_SERIAL_PID = 0x1001;

export type InstallOptions = {
  fetchFn?: typeof fetch;
  base?: string;
  /** esptool-js, for tests; loaded on demand otherwise. */
  esptool?: () => Promise<Pick<typeof import("esptool-js"), "ESPLoader" | "Transport">>;
};

/** A terminal for esptool-js that says nothing: its log lines are for people debugging, not for this page. */
const quiet = { clean: () => undefined, write: () => undefined, writeLine: () => undefined };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timeout")), ms)));
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/**
 * Flashes the manifest's images for this chip's flash size: connect (esptool-js resets the chip into its ROM
 * bootloader, over the ESP32-S3's built-in USB too), check it is an ESP32-S3, fetch and check each part, write them
 * all (no erase), then restart into the new firmware. The port must not be open elsewhere.
 */
export async function installFirmware(port: SerialPortLike, manifest: FirmwareManifest, onProgress: (p: FlashProgress) => void,
  opts: InstallOptions = {}): Promise<void> {
  const fetchFn = opts.fetchFn ?? fetch;
  const base = opts.base ?? FIRMWARE_BASE;
  onProgress({ phase: "connecting", pct: 0 });
  let esptool: Pick<typeof import("esptool-js"), "ESPLoader" | "Transport">;
  try {
    esptool = await (opts.esptool ?? (() => import("esptool-js")))();
  } catch (e) {
    throw new FirmwareError("failed", e);
  }
  type Port = ConstructorParameters<typeof esptool.Transport>[0];
  const transport = new esptool.Transport(port as unknown as Port, false);
  // Web Serial can't change the baud rate in place, so esptool-js closes and reopens the port to go faster. On the
  // ESP32-S3's built-in USB-Serial/JTAG the baud rate means nothing, and the reopen can restart the chip out of its
  // bootloader, so there it stays at one rate.
  const info = port.getInfo?.() ?? {};
  const builtInUsb = info.usbVendorId === ESPRESSIF_VID && info.usbProductId === USB_JTAG_SERIAL_PID;
  const loader = new esptool.ESPLoader({ transport, baudrate: FLASH_BAUD, romBaudrate: builtInUsb ? FLASH_BAUD : ROM_BAUD, terminal: quiet });
  let connected = false;
  try {
    try {
      await loader.main();
      connected = true;
    } catch (e) {
      throw new FirmwareError("connect", e);
    }
    if (loader.chip?.CHIP_NAME !== "ESP32-S3") throw new FirmwareError("not_s3");
    let size: string | undefined;
    try {
      size = await loader.detectFlashSize();
    } catch {
      size = undefined;
    }
    const pick = boardFor(manifest, size);
    if (!pick) throw new FirmwareError("no_firmware");

    const fileArray: Array<{ data: Uint8Array; address: number }> = [];
    for (const part of pick.board.parts) {
      let data: Uint8Array;
      try {
        const res = await fetchFn(`${base}${part.file}`, { cache: "no-cache", credentials: "same-origin" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = new Uint8Array(await res.arrayBuffer());
      } catch (e) {
        throw new FirmwareError("failed", e);
      }
      if ((await sha256Hex(data)) !== part.sha256.toLowerCase()) throw new FirmwareError("bad_image");
      fileArray.push({ data, address: part.offset });
    }

    // Overall progress, weighted by each part's size (esptool-js reports compressed bytes per part).
    const sizes = fileArray.map((f) => f.data.length);
    const total = sizes.reduce((a, b) => a + b, 0) || 1;
    const before = sizes.map((_, i) => sizes.slice(0, i).reduce((a, b) => a + b, 0));
    let last = -1;
    onProgress({ phase: "writing", pct: 0 });
    try {
      await loader.writeFlash({
        fileArray,
        flashMode: manifest.flashMode,
        flashFreq: manifest.flashFreq,
        flashSize: "detect",
        eraseAll: false,
        compress: true,
        reportProgress: (i, written, partTotal) => {
          const done = (before[i] ?? 0) + (sizes[i] ?? 0) * (partTotal > 0 ? Math.min(1, written / partTotal) : 0);
          const pct = Math.min(99, Math.floor((done / total) * 100));
          if (pct !== last) {
            last = pct;
            onProgress({ phase: "writing", pct });
          }
        },
      });
    } catch (e) {
      throw new FirmwareError("failed", e);
    }
    onProgress({ phase: "restarting", pct: 100 });
  } finally {
    // Restart into the firmware (new, or the old one when something above refused), then let the port go.
    if (connected) {
      try {
        // esptool-js 0.7.1's HardReset only releases RTS; hold the chip in reset first (EN low, GPIO0 high), as
        // esptool.py does, so the release really restarts it.
        await transport.setDTR(false);
        await transport.setRTS(true);
        await sleep(100);
        await within(loader.after("hard_reset"), 3_000);
      } catch {
        // the chip may already be gone from the bus
      }
    }
    try {
      await within(transport.disconnect(), 3_000);
    } catch {
      // already closed, or the device went away with the restart
    }
  }
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** How long the Keyboard may take to come back on USB after the restart. */
export const REOPEN_MS = 20_000;
/** Tries at reaching the ROM bootloader, and how long to look for the port again between them. */
const CONNECT_ATTEMPTS = 3;
const CONNECT_RETRY_MS = 5_000;

/** The real thing: the hub's manifest (fetched once), esptool-js over the port the setup link used, and Web Serial. */
export function webFirmware(fetchFn: typeof fetch = (...a) => fetch(...a)): UsbFirmware {
  let manifest: Promise<FirmwareManifest | null> | null = null;
  const get = () => (manifest ??= fetchFirmwareManifest(fetchFn));
  return {
    latest: async () => {
      const m = await get();
      return m ? { version: m.version } : null;
    },
    pick: async () => {
      await pickUsbPort();
    },
    install: async (onProgress) => {
      const m = await get();
      if (!m) throw new FirmwareError("no_firmware");
      // A blank or erased Keyboard restarts every couple of seconds, and on its built-in USB each restart drops the
      // port for a moment: if the bootloader didn't answer, find the port again (it may be a new object) and retry.
      for (let attempt = 1; ; attempt++) {
        const port = attempt === 1 ? usbPort() : await findUsbPort(CONNECT_RETRY_MS);
        if (!port) throw new FirmwareError(attempt === 1 ? "failed" : "connect");
        try {
          await installFirmware(port, m, onProgress, { fetchFn });
          return;
        } catch (e) {
          if (!(e instanceof FirmwareError && e.kind === "connect") || attempt >= CONNECT_ATTEMPTS) throw e;
        }
      }
    },
    reopen: () => reopenUsb(REOPEN_MS),
  };
}

/** The firmware source this page uses: the simulator's when it supplied one, the hub's with Web Serial, else none. */
export function usbFirmware(): UsbFirmware | null {
  const o = usbFirmwareOverride();
  if (o !== undefined) return o;
  return webSerial() ? webFirmware() : null;
}
