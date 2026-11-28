// The USB transport: lines split anywhere, log noise, answers matched to commands, timeouts, a pulled cable.
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetUsbPort, LineLink, openSerialLink, openUsb, reopenUsb, type SerialLike, type SerialPortLike, SerialLinkError, usbPort } from "../src/serial";

const STATUS = { fw: "0.3.4", mode: "touch", wifi: "unset", server: "unset", bleConnected: false, name: "Clicker-F429" };

function link() {
  const written: string[] = [];
  const release = vi.fn(async () => undefined);
  const l = new LineLink(async (t) => void written.push(t), release);
  return { l, written, release };
}

describe("the USB line protocol", () => {
  it("joins lines split across chunks and skips the firmware's log lines", () => {
    const { l } = link();
    const seen: unknown[] = [];
    l.onStatus((s) => seen.push(s));
    const line = `setup-status ${JSON.stringify(STATUS)}\r\n`;
    l.feed("I (1203) wifi: sta start\nsetup-st");
    l.feed(line.slice("setup-st".length, 30));
    l.feed(line.slice(30) + "E (1300) bridge: socket closed\n");
    l.feed("setup-status {not json}\nsetup-ok\n");
    expect(seen).toEqual([STATUS]);
    expect(l.status).toEqual(STATUS);
    expect(l.statusSeq).toBe(1);
  });

  it("writes one line per command and resolves on its setup-ok", async () => {
    const { l, written } = link();
    const p = l.send({ op: "set_wifi", ssid: "Home", password: "secret-pass" });
    expect(written).toEqual(['setup {"op":"set_wifi","ssid":"Home","password":"secret-pass"}\n']);
    l.feed("setup-ok scan_wifi\n"); // not this one's
    let done = false;
    void p.then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    l.feed("setup-ok set_wifi\n");
    await expect(p).resolves.toBeUndefined();
  });

  it("setup-err refuses the oldest command still waiting", async () => {
    const { l } = link();
    const p = l.send({ op: "pair" });
    l.feed("setup-err busy\n");
    await expect(p).rejects.toMatchObject({ kind: "refused", code: "busy" });
  });

  it("times out when the Clicker says nothing", async () => {
    const { l } = link();
    await expect(l.send({ op: "status" }, 20)).rejects.toMatchObject({ kind: "timeout" });
  });

  it("scanWifi resolves with the next networks line, or times out", async () => {
    const { l, written } = link();
    const p = l.scanWifi(500);
    expect(written).toEqual(['setup {"op":"scan_wifi"}\n']);
    l.feed("setup-ok scan_wifi\n");
    l.feed('setup-networks {"networks":[{"ssid":"Home","rssi":-50,"secure":true}]}\n');
    await expect(p).resolves.toEqual([{ ssid: "Home", rssi: -50, secure: true }]);
    await expect(l.scanWifi(20)).rejects.toMatchObject({ kind: "timeout" });
  });

  it("a bad command never echoes its secrets", async () => {
    const { l, written } = link();
    const e = await l.send({ op: "set_server", origin: "http://plain.example", rigId: "clk_1", bridgeToken: "SECRET-KEY" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SerialLinkError);
    expect((e as SerialLinkError).kind).toBe("invalid");
    expect(String((e as Error).message)).not.toContain("SECRET");
    expect(written).toEqual([]);
  });

  it("a pulled cable fails what is waiting, tells once, and releases the port", async () => {
    const { l, release } = link();
    const lost = vi.fn();
    l.onLost(lost);
    const p = l.send({ op: "status" });
    l.lost();
    l.lost();
    await expect(p).rejects.toMatchObject({ kind: "lost" });
    expect(lost).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    await expect(l.send({ op: "status" })).rejects.toMatchObject({ kind: "lost" });
    await l.close();
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe("Web Serial", () => {
  function fakePort() {
    let push!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>({ start: (c) => void (push = c) });
    const written: string[] = [];
    const dec = new TextDecoder();
    const writable = new WritableStream<Uint8Array>({ write: (chunk) => void written.push(dec.decode(chunk)) });
    const port: SerialPortLike & { closed: boolean; signals: unknown[] } = {
      closed: false, signals: [],
      open: vi.fn(async () => undefined),
      close: vi.fn(async function (this: void) {
        port.closed = true;
      }),
      setSignals: vi.fn(async (s) => void port.signals.push(s)),
      readable, writable,
    };
    const serial = new EventTarget() as SerialLike;
    const enc = new TextEncoder();
    return { port, serial, written, send: (t: string) => push.enqueue(enc.encode(t)), fail: () => push.error(new Error("device lost")) };
  }

  it("opens at 115200, clears DTR and RTS, reads lines and closes cleanly", async () => {
    const f = fakePort();
    const l = await openSerialLink(f.port, f.serial);
    expect(f.port.open).toHaveBeenCalledWith({ baudRate: 115200 });
    expect(f.port.signals).toEqual([{ dataTerminalReady: false, requestToSend: false }]);
    const got = new Promise((r) => l.onStatus(r));
    l.post({ op: "status" });
    f.send(`boot log\nsetup-status ${JSON.stringify(STATUS)}\n`);
    await expect(got).resolves.toEqual(STATUS);
    await vi.waitFor(() => expect(f.written.join("")).toBe('setup {"op":"status"}\n'));
    await l.close();
    expect(f.port.closed).toBe(true);
  });

  it("a read error (cable pulled) is reported as lost", async () => {
    const f = fakePort();
    const l = await openSerialLink(f.port, f.serial);
    const lost = vi.fn();
    l.onLost(lost);
    f.fail();
    await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(f.port.closed).toBe(true));
  });
});

describe("finding the Keyboard again after it restarts", () => {
  const BUILT_IN = { usbVendorId: 0x303a, usbProductId: 0x1001 };
  function port(info: { usbVendorId?: number; usbProductId?: number }, opts: { failOpens?: number } = {}) {
    let fails = opts.failOpens ?? 0;
    const p = {
      opened: 0,
      getInfo: () => info,
      open: vi.fn(async () => {
        if (fails > 0) {
          fails--;
          throw new DOMException("The device has been lost.", "NetworkError");
        }
        p.opened++;
      }),
      close: vi.fn(async () => undefined),
      setSignals: vi.fn(async () => undefined),
      get readable() {
        return new ReadableStream<Uint8Array>();
      },
      get writable() {
        return new WritableStream<Uint8Array>();
      },
    };
    return p;
  }
  function webSerialWith(first: SerialPortLike, getPorts: () => SerialPortLike[]) {
    const serial = Object.assign(new EventTarget(), {
      requestPort: vi.fn(async () => first),
      getPorts: vi.fn(async () => getPorts()),
    });
    Object.defineProperty(navigator, "serial", { configurable: true, value: serial });
    return serial;
  }
  afterEach(() => {
    delete (navigator as { serial?: unknown }).serial;
    forgetUsbPort();
  });

  it("remembers the picked port for the installer, and reopens the same one when it is still there", async () => {
    const a = port(BUILT_IN, { failOpens: 0 });
    webSerialWith(a, () => [a]);
    const first = await openUsb();
    expect(usbPort()).toBe(a);
    await first.close();
    const again = await reopenUsb(2_000, { everyMs: 5, firstMs: 0 });
    expect(a.opened).toBe(2);
    expect(usbPort()).toBe(a);
    await again.close();
  });

  it("finds it as a new port with the same USB ids after it came back, retrying until it does", async () => {
    const a = port(BUILT_IN);
    const other = port({ usbVendorId: 0x1a86, usbProductId: 0x55d3 });
    const b = port(BUILT_IN, { failOpens: 1 });
    let calls = 0;
    const serial = webSerialWith(a, () => (++calls < 3 ? [other] : [other, b]));
    await (await openUsb()).close();
    const link = await reopenUsb(2_000, { everyMs: 5, firstMs: 0 });
    expect(b.opened).toBe(1);
    expect(other.open).not.toHaveBeenCalled();
    expect(usbPort()).toBe(b);
    expect(serial.getPorts.mock.calls.length).toBeGreaterThanOrEqual(4);
    await link.close();
  });

  it("gives up after the timeout when it never comes back", async () => {
    const a = port(BUILT_IN);
    webSerialWith(a, () => []);
    await (await openUsb()).close();
    await expect(reopenUsb(40, { everyMs: 5, firstMs: 0 })).rejects.toThrow();
  });
});
