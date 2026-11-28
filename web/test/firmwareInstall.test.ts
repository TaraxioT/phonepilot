// Install or update firmware on its own (no setup link, no phone): choosing → installing → done, and each way out.
import { describe, expect, it, vi } from "vitest";
import { FirmwareError, type FlashProgress, type UsbFirmware } from "../src/flash";
import { FIRMWARE_WORDS, FirmwareInstall, type FirmwareStage, installFailure } from "../src/firmwareInstall";
import { UsbCancelled } from "../src/serial";

function fakeFirmware(o: { latest?: string | null; pick?: () => Promise<void>; fail?: Error } = {}) {
  const fw = {
    latest: vi.fn(async () => (o.latest === null ? null : { version: o.latest ?? "0.3.7" })),
    pick: vi.fn(o.pick ?? (async () => undefined)),
    install: vi.fn(async (onProgress: (p: FlashProgress) => void) => {
      onProgress({ phase: "connecting", pct: 0 });
      onProgress({ phase: "writing", pct: 41.6 });
      await new Promise((r) => setTimeout(r, 2));
      if (o.fail) throw o.fail;
      onProgress({ phase: "restarting", pct: 100 });
    }),
    reopen: vi.fn(async () => {
      throw new Error("not used here");
    }),
  } satisfies UsbFirmware;
  return fw;
}

function watch(f: FirmwareInstall) {
  const stages: FirmwareStage[] = [];
  f.subscribe(() => {
    const st = f.get().stage;
    if (stages.at(-1) !== st) stages.push(st);
  });
  return stages;
}

describe("installing firmware on its own", () => {
  it("knows the version, asks for the port, installs with whole percentages, and says which version it installed", async () => {
    const fw = fakeFirmware();
    const f = new FirmwareInstall(fw);
    await vi.waitFor(() => expect(f.get().latest).toBe("0.3.7"));
    const stages = watch(f);
    await f.start();
    expect(fw.pick).toHaveBeenCalledTimes(1);
    expect(stages.map((s) => s.k)).toEqual(["choosing", "installing", "installing", "installing", "installing", "done"]);
    expect(stages).toContainEqual({ k: "installing", phase: "writing", pct: 42 });
    expect(f.get().stage).toEqual({ k: "done", version: "0.3.7" });
    expect(FIRMWARE_WORDS.done("0.3.7")).toBe("Firmware 0.3.7 installed.");
  });

  it("closing the port list: cancelled, nothing installed; choosing again works", async () => {
    let n = 0;
    const fw = fakeFirmware({ pick: async () => {
      if (++n === 1) throw new UsbCancelled();
    } });
    const f = new FirmwareInstall(fw);
    await f.start();
    expect(f.get().stage).toEqual({ k: "cancelled" });
    expect(fw.install).not.toHaveBeenCalled();
    await f.start();
    expect(f.get().stage.k).toBe("done");
  });

  it("a port that won't open, and each failed install, say what to do, with the BOOT button for a Keyboard that keeps restarting", async () => {
    const f = new FirmwareInstall(fakeFirmware({ pick: async () => {
      throw new DOMException("Failed to open", "NetworkError");
    } }));
    await f.start();
    expect(f.get().stage).toEqual({ k: "failed", message: FIRMWARE_WORDS.cantOpen });
    expect(FIRMWARE_WORDS.cantOpen).toMatch(/hold its BOOT button while you plug it back in/);

    for (const [err, words] of [[new FirmwareError("connect"), FIRMWARE_WORDS.connect], [new FirmwareError("failed"), FIRMWARE_WORDS.failed],
      [new FirmwareError("not_s3"), FIRMWARE_WORDS.notS3], [new FirmwareError("bad_image"), FIRMWARE_WORDS.badDownload], [new Error("x"), FIRMWARE_WORDS.failed]] as const) {
      const g = new FirmwareInstall(fakeFirmware({ fail: err }));
      await g.start();
      expect(g.get().stage).toEqual({ k: "failed", message: words });
      expect(installFailure(err)).toBe(words);
    }
    expect(FIRMWARE_WORDS.connect).toMatch(/hold its BOOT button while you plug it back in/);
    expect(FIRMWARE_WORDS.failed).toMatch(/hold its BOOT button while you plug it back in/);
  });

  it("no firmware on the hub, or no Web Serial: nothing to start", async () => {
    const fw = fakeFirmware({ latest: null });
    const f = new FirmwareInstall(fw);
    await vi.waitFor(() => expect(f.get().latest).toBeNull());
    const g = new FirmwareInstall(null);
    expect(g.get().latest).toBeNull();
    await g.start();
    expect(g.get().stage).toEqual({ k: "idle" });
  });

  it("one install at a time, and a closed sheet shows nothing more", async () => {
    const fw = fakeFirmware();
    const f = new FirmwareInstall(fw);
    const first = f.start();
    void f.start();
    expect(fw.pick).toHaveBeenCalledTimes(1);
    f.close();
    await first;
    expect(f.get().stage.k).not.toBe("done");
  });
});
