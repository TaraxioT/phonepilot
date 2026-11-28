// Installing firmware from the page: the hub's manifest, which image fits the flash, version order, and the install
// itself against a stand-in esptool-js (which parts go where, the flash settings, and that a bad image is never written).
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { boardFor, fetchFirmwareManifest, FirmwareError, type FirmwareManifest, installFirmware, olderThan, webFirmware } from "../src/flash";
import { forgetUsbPort, type SerialPortLike } from "../src/serial";

// ── a stand-in esptool-js ──
const esp = vi.hoisted(() => ({
  chipName: "ESP32-S3",
  flashSize: "4MB" as string | undefined,
  mainFails: false,
  /** main() fails this many more times, then works (a Keyboard restarting in a loop). */
  mainFailsLeft: 0,
  devices: [] as unknown[],
  calls: [] as string[],
  writeOptions: null as null | Record<string, unknown>,
  loaderOptions: null as null | Record<string, unknown>,
  signals: [] as Array<[string, boolean]>,
}));

vi.mock("esptool-js", () => {
  class Transport {
    constructor(readonly device: unknown, readonly tracing: boolean) {
      esp.calls.push("transport");
      esp.devices.push(device);
    }
    async setDTR(v: boolean) {
      esp.signals.push(["dtr", v]);
    }
    async setRTS(v: boolean) {
      esp.signals.push(["rts", v]);
    }
    async disconnect() {
      esp.calls.push("disconnect");
    }
  }
  class ESPLoader {
    chip = { CHIP_NAME: esp.chipName };
    constructor(opts: Record<string, unknown>) {
      esp.loaderOptions = opts;
    }
    async main() {
      esp.calls.push("main");
      if (esp.mainFails) throw new Error("Failed to connect with the device");
      if (esp.mainFailsLeft > 0) {
        esp.mainFailsLeft--;
        throw new Error("Failed to connect with the device");
      }
      this.chip = { CHIP_NAME: esp.chipName };
      return `${esp.chipName} (QFN56) (revision v0.2)`;
    }
    async detectFlashSize() {
      esp.calls.push("detectFlashSize");
      return esp.flashSize;
    }
    async writeFlash(o: { fileArray: Array<{ data: Uint8Array; address: number }>; reportProgress?: (i: number, w: number, t: number) => void }) {
      esp.calls.push("writeFlash");
      esp.writeOptions = o as unknown as Record<string, unknown>;
      o.fileArray.forEach((f, i) => {
        o.reportProgress?.(i, 0, 10);
        o.reportProgress?.(i, 10, 10);
      });
    }
    async after(mode: string) {
      esp.calls.push(`after ${mode}`);
    }
  }
  return { Transport, ESPLoader };
});

const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

const FILES: Record<string, Uint8Array> = {
  "s3_4mb/bootloader.bin": bytes(100, 1),
  "s3_4mb/partitions.bin": bytes(30, 2),
  "s3_4mb/boot_app0.bin": bytes(20, 3),
  "s3_4mb/firmware.bin": bytes(850, 4),
  "s3/bootloader.bin": bytes(100, 5),
  "s3/partitions.bin": bytes(30, 6),
  "s3/boot_app0.bin": bytes(20, 3),
  "s3/firmware.bin": bytes(850, 7),
};
const parts = (env: string) => ["bootloader", "partitions", "boot_app0", "firmware"].map((n, i) => {
  const file = `${env}/${n}.bin`;
  return { file, offset: [0, 0x8000, 0xe000, 0x10000][i]!, sha256: sha(FILES[file]!) };
});
const MANIFEST: FirmwareManifest = {
  version: "0.3.7", flashMode: "dio", flashFreq: "80m",
  boards: {
    s3_4mb: { name: "4 MB", flashSize: "4MB", parts: parts("s3_4mb") },
    s3: { name: "16 MB", flashSize: "16MB", parts: parts("s3") },
  },
};

function fakeFetch(files: Record<string, Uint8Array> = FILES) {
  const urls: string[] = [];
  const fn = vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    urls.push(u);
    const f = files[u.replace(/^\/firmware\//, "")];
    return f ? new Response(f.slice()) : new Response("nope", { status: 404 });
  }) as unknown as typeof fetch;
  return { fn, urls };
}

const port = (info: { usbVendorId?: number; usbProductId?: number } = { usbVendorId: 0x303a, usbProductId: 0x1001 }) =>
  ({ getInfo: () => info }) as unknown as SerialPortLike;

beforeEach(() => {
  esp.chipName = "ESP32-S3";
  esp.flashSize = "4MB";
  esp.mainFails = false;
  esp.mainFailsLeft = 0;
  esp.devices = [];
  esp.calls = [];
  esp.writeOptions = null;
  esp.loaderOptions = null;
  esp.signals = [];
});

describe("which image fits", () => {
  it("16 MB or more takes the 16 MB image; smaller or unknown takes the 4 MB one", () => {
    expect(boardFor(MANIFEST, "16MB")?.key).toBe("s3");
    expect(boardFor(MANIFEST, "32MB")?.key).toBe("s3");
    expect(boardFor(MANIFEST, "8MB")?.key).toBe("s3_4mb");
    expect(boardFor(MANIFEST, "4MB")?.key).toBe("s3_4mb");
    expect(boardFor(MANIFEST, "4MB-c1")?.key).toBe("s3_4mb");
    expect(boardFor(MANIFEST, "512KB")?.key).toBe("s3_4mb");
    expect(boardFor(MANIFEST, undefined)?.key).toBe("s3_4mb");
    expect(boardFor(MANIFEST, "nonsense")?.key).toBe("s3_4mb");
  });

  it("falls back to the 4 MB image when there is no 16 MB one, and gives nothing when the small one is missing", () => {
    const only4: FirmwareManifest = { ...MANIFEST, boards: { s3_4mb: MANIFEST.boards.s3_4mb! } };
    expect(boardFor(only4, "16MB")?.key).toBe("s3_4mb");
    const only16: FirmwareManifest = { ...MANIFEST, boards: { s3: MANIFEST.boards.s3! } };
    expect(boardFor(only16, "16MB")?.key).toBe("s3");
    expect(boardFor(only16, "4MB")).toBeNull();
  });
});

describe("version order", () => {
  it("compares x.y.z numerically", () => {
    expect(olderThan("0.3.6", "0.3.7")).toBe(true);
    expect(olderThan("0.3.7", "0.3.7")).toBe(false);
    expect(olderThan("0.3.8", "0.3.7")).toBe(false);
    expect(olderThan("0.3.10", "0.3.9")).toBe(false);
    expect(olderThan("0.2.99", "0.3.0")).toBe(true);
    expect(olderThan("1.0.0", "0.9.9")).toBe(false);
    expect(olderThan("v0.3.4", "0.3.7")).toBe(true);
    expect(olderThan("0.3.7-dirty", "0.3.7")).toBe(false);
  });
  it("is never older when either side isn't a version", () => {
    expect(olderThan("", "0.3.7")).toBe(false);
    expect(olderThan("dev", "0.3.7")).toBe(false);
    expect(olderThan("0.3.6", "latest")).toBe(false);
  });
});

describe("the hub's manifest", () => {
  const serve = (body: string, init?: ResponseInit) => vi.fn(async () => new Response(body, init)) as unknown as typeof fetch;

  it("parses a good one from /firmware/manifest.json", async () => {
    const f = serve(JSON.stringify(MANIFEST), { headers: { "content-type": "application/json" } });
    expect(await fetchFirmwareManifest(f)).toEqual(MANIFEST);
    expect((f as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0]).toBe("/firmware/manifest.json");
  });

  it("the app's index.html (a missing file on the hub) means no firmware", async () => {
    expect(await fetchFirmwareManifest(serve("<!doctype html><html><body><div id=root></div></body></html>", { headers: { "content-type": "text/html" } }))).toBeNull();
  });

  it("a 404, a network error, or the wrong shape means no firmware", async () => {
    expect(await fetchFirmwareManifest(serve("not found", { status: 404 }))).toBeNull();
    expect(await fetchFirmwareManifest(vi.fn(async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch)).toBeNull();
    expect(await fetchFirmwareManifest(serve(JSON.stringify({ version: "0.3.7" })))).toBeNull();
    expect(await fetchFirmwareManifest(serve(JSON.stringify({ ...MANIFEST, boards: {} })))).toBeNull();
    expect(await fetchFirmwareManifest(serve(JSON.stringify({ ...MANIFEST, version: "latest" })))).toBeNull();
  });

  it("refuses paths that leave /firmware/", async () => {
    for (const file of ["../secret.bin", "/etc/passwd", "https://evil.example/x.bin", "s3/../../x.bin"]) {
      const bad = { ...MANIFEST, boards: { s3_4mb: { ...MANIFEST.boards.s3_4mb!, parts: [{ file, offset: 0, sha256: "a".repeat(64) }] } } };
      expect(await fetchFirmwareManifest(serve(JSON.stringify(bad)))).toBeNull();
    }
  });
});

describe("installing", () => {
  it("writes the 4 MB image's four parts at their offsets with the manifest's flash settings, no erase, then restarts", async () => {
    const f = fakeFetch();
    const progress: Array<{ phase: string; pct: number }> = [];
    await installFirmware(port(), MANIFEST, (p) => progress.push(p), { fetchFn: f.fn });

    expect(esp.calls).toEqual(["transport", "main", "detectFlashSize", "writeFlash", "after hard_reset", "disconnect"]);
    expect(f.urls).toEqual(["/firmware/s3_4mb/bootloader.bin", "/firmware/s3_4mb/partitions.bin", "/firmware/s3_4mb/boot_app0.bin", "/firmware/s3_4mb/firmware.bin"]);
    const w = esp.writeOptions as { fileArray: Array<{ data: Uint8Array; address: number }> } & Record<string, unknown>;
    expect(w.fileArray.map((x) => x.address)).toEqual([0, 0x8000, 0xe000, 0x10000]);
    expect(w.fileArray[3]!.data).toBeInstanceOf(Uint8Array);
    expect(w.fileArray[3]!.data).toEqual(FILES["s3_4mb/firmware.bin"]);
    expect(w).toMatchObject({ flashMode: "dio", flashFreq: "80m", flashSize: "detect", eraseAll: false, compress: true });
    // Nothing lands on the settings area (NVS at 0x9000–0xE000).
    for (const x of w.fileArray) expect(x.address >= 0xe000 || x.address + x.data.length <= 0x9000).toBe(true);

    expect(progress[0]).toEqual({ phase: "connecting", pct: 0 });
    const writing = progress.filter((p) => p.phase === "writing").map((p) => p.pct);
    expect(writing[0]).toBe(0);
    expect(writing).toEqual([...writing].sort((a, b) => a - b));
    expect(Math.max(...writing)).toBe(99);
    expect(progress.at(-1)).toEqual({ phase: "restarting", pct: 100 });
    // EN held low, then released by after("hard_reset").
    expect(esp.signals).toEqual([["dtr", false], ["rts", true]]);
  });

  it("a 16 MB chip gets the 16 MB image", async () => {
    esp.flashSize = "16MB";
    const f = fakeFetch();
    await installFirmware(port(), MANIFEST, () => undefined, { fetchFn: f.fn });
    expect(f.urls[3]).toBe("/firmware/s3/firmware.bin");
  });

  it("over the ESP32-S3's built-in USB it stays at one baud rate; through a USB-serial chip it goes to 460800 after 115200", async () => {
    await installFirmware(port(), MANIFEST, () => undefined, { fetchFn: fakeFetch().fn });
    expect(esp.loaderOptions).toMatchObject({ baudrate: 460800, romBaudrate: 460800 });
    await installFirmware(port({ usbVendorId: 0x1a86, usbProductId: 0x55d3 }), MANIFEST, () => undefined, { fetchFn: fakeFetch().fn });
    expect(esp.loaderOptions).toMatchObject({ baudrate: 460800, romBaudrate: 115200 });
  });

  it("refuses a chip that isn't an ESP32-S3, writes nothing, and restarts it", async () => {
    esp.chipName = "ESP32";
    const err = await installFirmware(port(), MANIFEST, () => undefined, { fetchFn: fakeFetch().fn }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FirmwareError);
    expect((err as FirmwareError).kind).toBe("not_s3");
    expect(esp.calls).not.toContain("writeFlash");
    expect(esp.calls.slice(-2)).toEqual(["after hard_reset", "disconnect"]);
  });

  it("an image whose sha256 doesn't match is never written", async () => {
    const tampered = { ...FILES, "s3_4mb/firmware.bin": bytes(850, 9) };
    const err = await installFirmware(port(), MANIFEST, () => undefined, { fetchFn: fakeFetch(tampered).fn }).catch((e: unknown) => e);
    expect((err as FirmwareError).kind).toBe("bad_image");
    expect(esp.calls).not.toContain("writeFlash");
    expect(esp.calls).toContain("disconnect");
  });

  it("a part that won't download fails before writing", async () => {
    const missing = { ...FILES };
    delete missing["s3_4mb/partitions.bin"];
    const err = await installFirmware(port(), MANIFEST, () => undefined, { fetchFn: fakeFetch(missing).fn }).catch((e: unknown) => e);
    expect((err as FirmwareError).kind).toBe("failed");
    expect(esp.calls).not.toContain("writeFlash");
  });

  it("no bootloader answering: fails, lets the port go, and doesn't try to restart what it never reached", async () => {
    esp.mainFails = true;
    const err = await installFirmware(port(), MANIFEST, () => undefined, { fetchFn: fakeFetch().fn }).catch((e: unknown) => e);
    expect((err as FirmwareError).kind).toBe("connect");
    expect(esp.calls).toEqual(["transport", "main", "disconnect"]);
  });
});

describe("the hub's installer over Web Serial", () => {
  function withSerial(first: SerialPortLike, later: () => SerialPortLike[]) {
    const serial = Object.assign(new EventTarget(), { requestPort: vi.fn(async () => first), getPorts: vi.fn(async () => later()) });
    Object.defineProperty(navigator, "serial", { configurable: true, value: serial });
    return serial;
  }
  const serve = () => {
    const files = { ...FILES, "manifest.json": new TextEncoder().encode(JSON.stringify(MANIFEST)) };
    return fakeFetch(files);
  };

  it("picks the port without opening a setup link, and retries when a restarting Keyboard's port comes back as a new one", async () => {
    const a = port();
    const b = port();
    withSerial(a, () => [b]);
    try {
      const f = serve();
      const fw = webFirmware(f.fn);
      expect(await fw.latest()).toEqual({ version: "0.3.7" });
      await fw.pick();
      esp.mainFailsLeft = 1;
      const progress: string[] = [];
      await fw.install((p) => progress.push(p.phase));
      expect(esp.devices).toEqual([a, b]);
      expect(esp.calls.filter((c) => c === "writeFlash")).toHaveLength(1);
      expect(progress.at(-1)).toBe("restarting");
    } finally {
      delete (navigator as { serial?: unknown }).serial;
      forgetUsbPort();
    }
  });

  it("gives up after three tries at the bootloader, with the BOOT-button kind of failure", async () => {
    const a = port();
    withSerial(a, () => [a]);
    try {
      const fw = webFirmware(serve().fn);
      await fw.pick();
      esp.mainFails = true;
      const err = await fw.install(() => undefined).catch((e: unknown) => e);
      expect((err as FirmwareError).kind).toBe("connect");
      expect(esp.calls.filter((c) => c === "main")).toHaveLength(3);
      expect(esp.calls).not.toContain("writeFlash");
    } finally {
      delete (navigator as { serial?: unknown }).serial;
      forgetUsbPort();
    }
  });
});
