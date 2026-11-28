// Setup over USB (contracts/src/setup.ts "Setup over USB", fw ≥ 0.3.4): the Clicker plugged into this computer, reached
// with Web Serial (Chrome and Edge on a computer). One line per message; the port also carries the firmware's log
// lines, so only lines parseSerialSetupLine recognises count. Nothing here logs: a command line can hold the Wi-Fi
// password or the Clicker's key.
import {
  parseSerialSetupLine,
  SERIAL_SETUP_BAUD,
  SerialSetupCommand,
  type SerialSetupError,
  type SerialSetupStatus,
  serialSetupLine,
  type WifiNetwork,
} from "@phonepilot/contracts";
import type { z } from "zod";
import type { UsbFirmware } from "./flash";
import type { UsbTiming } from "./usbSetup";

/** A command as written (password may be left out for an open network). */
export type SetupCmd = z.input<typeof SerialSetupCommand>;

/** Why a link call failed: refused by the Clicker, no answer in time, or the link is gone (cable pulled, closed). */
export class SerialLinkError extends Error {
  constructor(readonly kind: "refused" | "timeout" | "lost" | "closed" | "invalid", readonly code?: SerialSetupError) {
    super(kind === "refused" ? `refused: ${code ?? ""}` : kind);
    this.name = "SerialLinkError";
  }
}

/** What the setup flow needs from a Clicker over USB. Tests and the simulator supply their own. */
export interface SetupLink {
  /** Sends a command and waits for its `setup-ok`; rejects on `setup-err`, after `timeoutMs`, or when the link goes. */
  send(cmd: SetupCmd, timeoutMs?: number): Promise<void>;
  /** Writes a command without waiting for an answer (the `status` poll while the Clicker may still be restarting). */
  post(cmd: SetupCmd): void;
  /** The newest `setup-status`, and how many have arrived so far (so a caller can ask for "one after this"). */
  readonly status: SerialSetupStatus | null;
  readonly statusSeq: number;
  onStatus(fn: (s: SerialSetupStatus, seq: number) => void): () => void;
  /** Starts a scan and resolves with the networks of the next `setup-networks` line. */
  scanWifi(timeoutMs: number): Promise<WifiNetwork[]>;
  /** Called once when the link goes by itself (cable pulled, read error). Not called for close(). */
  onLost(fn: () => void): () => void;
  /** Releases the reader and writer and closes the port. Safe to call twice. */
  close(): Promise<void>;
}

export const SEND_TIMEOUT_MS = 5_000;

type Pending = { op: string; resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

/**
 * The line protocol over any byte stream: feed it text as it arrives (chunks split anywhere), give it a writer.
 * The Web Serial wrapper below and the tests use it as is.
 */
export class LineLink implements SetupLink {
  status: SerialSetupStatus | null = null;
  statusSeq = 0;
  private buf = "";
  private pending: Pending[] = [];
  private statusFns = new Set<(s: SerialSetupStatus, seq: number) => void>();
  private networkFns = new Set<(n: WifiNetwork[]) => void>();
  private lostFns = new Set<() => void>();
  private ended: "lost" | "closed" | null = null;

  constructor(private readonly write: (text: string) => Promise<void>, private readonly release: () => Promise<void> = async () => undefined) {}

  /** Text from the Clicker. Lines end with "\n" (a "\r" before it is dropped). */
  feed(text: string) {
    this.buf += text;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      this.line(line);
    }
    // A log line with no end shouldn't grow forever.
    if (this.buf.length > 8_192) this.buf = "";
  }

  private line(raw: string) {
    const m = parseSerialSetupLine(raw);
    if (!m) return;
    switch (m.t) {
      case "ok": {
        const i = this.pending.findIndex((p) => p.op === m.op);
        const p = i >= 0 ? this.pending.splice(i, 1)[0] : undefined;
        if (p) {
          clearTimeout(p.timer);
          p.resolve();
        }
        break;
      }
      case "err": {
        // setup-err names no command: it answers the oldest one still waiting.
        const p = this.pending.shift();
        if (p) {
          clearTimeout(p.timer);
          p.reject(new SerialLinkError("refused", m.code));
        }
        break;
      }
      case "status":
        this.status = m.status;
        this.statusSeq += 1;
        for (const fn of [...this.statusFns]) fn(m.status, this.statusSeq);
        break;
      case "networks":
        for (const fn of [...this.networkFns]) fn(m.networks);
        break;
    }
  }

  private lineFor(cmd: SetupCmd): string {
    try {
      return serialSetupLine(cmd) + "\n";
    } catch {
      // Never echo the command: it may hold the password or the key.
      throw new SerialLinkError("invalid");
    }
  }

  send(cmd: SetupCmd, timeoutMs = SEND_TIMEOUT_MS): Promise<void> {
    if (this.ended) return Promise.reject(new SerialLinkError(this.ended));
    let text: string;
    try {
      text = this.lineFor(cmd);
    } catch (e) {
      return Promise.reject(e);
    }
    return new Promise<void>((resolve, reject) => {
      const p: Pending = {
        op: cmd.op, resolve, reject,
        timer: setTimeout(() => {
          this.pending = this.pending.filter((x) => x !== p);
          reject(new SerialLinkError("timeout"));
        }, timeoutMs),
      };
      this.pending.push(p);
      this.write(text).catch(() => this.lost());
    });
  }

  post(cmd: SetupCmd) {
    if (this.ended) return;
    let text: string;
    try {
      text = this.lineFor(cmd);
    } catch {
      return;
    }
    this.write(text).catch(() => this.lost());
  }

  onStatus(fn: (s: SerialSetupStatus, seq: number) => void) {
    this.statusFns.add(fn);
    return () => void this.statusFns.delete(fn);
  }

  scanWifi(timeoutMs: number): Promise<WifiNetwork[]> {
    if (this.ended) return Promise.reject(new SerialLinkError(this.ended));
    return new Promise<WifiNetwork[]>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.networkFns.delete(onNets);
        this.lostFns.delete(onGone);
      };
      const onNets = (n: WifiNetwork[]) => {
        done();
        resolve(n);
      };
      const onGone = () => {
        done();
        reject(new SerialLinkError("lost"));
      };
      const timer = setTimeout(() => {
        done();
        reject(new SerialLinkError("timeout"));
      }, timeoutMs);
      this.networkFns.add(onNets);
      this.lostFns.add(onGone);
      this.send({ op: "scan_wifi" }).catch((e: unknown) => {
        done();
        reject(e instanceof Error ? e : new SerialLinkError("lost"));
      });
    });
  }

  onLost(fn: () => void) {
    this.lostFns.add(fn);
    return () => void this.lostFns.delete(fn);
  }

  /** The stream ended or failed underneath (cable pulled). */
  lost() {
    if (this.ended) return;
    this.ended = "lost";
    this.failPending("lost");
    for (const fn of [...this.lostFns]) fn();
    this.lostFns.clear();
    void this.release().catch(() => undefined);
  }

  async close() {
    if (this.ended === "closed") return;
    const was = this.ended;
    this.ended = "closed";
    this.failPending("closed");
    this.lostFns.clear();
    this.statusFns.clear();
    this.networkFns.clear();
    if (was !== "lost") await this.release().catch(() => undefined);
  }

  private failPending(kind: "lost" | "closed") {
    for (const p of this.pending) {
      clearTimeout(p.timer);
      p.reject(new SerialLinkError(kind));
    }
    this.pending = [];
  }
}

// ── Web Serial ────────────────────────────────────────────────────────────────────────────────────────────────────
// No bundled types for Web Serial here: just the members this file uses.
export interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  setSignals?(signals: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>;
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  getInfo?(): UsbPortInfo;
}
export type UsbPortInfo = { usbVendorId?: number; usbProductId?: number };
export interface SerialLike extends EventTarget {
  requestPort(options?: { filters?: Array<{ usbVendorId?: number; usbProductId?: number }> }): Promise<SerialPortLike>;
  /** The ports this page may already use (picked before). After a restart the Keyboard comes back here. */
  getPorts?(): Promise<SerialPortLike[]>;
}

/** USB vendors of the Clicker's boards: Espressif (native USB), WCH (CH340/CH343), Silicon Labs (CP210x), FTDI. */
export const CLICKER_USB_FILTERS = [{ usbVendorId: 0x303a }, { usbVendorId: 0x1a86 }, { usbVendorId: 0x10c4 }, { usbVendorId: 0x0403 }];

export function webSerial(): SerialLike | null {
  if (typeof navigator === "undefined" || !("serial" in navigator)) return null;
  return (navigator as Navigator & { serial: SerialLike }).serial;
}

/** Thrown by openUsb when the person closed the browser's port list without picking one. */
export class UsbCancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "UsbCancelled";
  }
}

/** Opens a port as a SetupLink: 115200 baud, both modem lines cleared (so the Clicker isn't held in reset). */
export async function openSerialLink(port: SerialPortLike, serial: SerialLike | null = webSerial()): Promise<SetupLink> {
  await port.open({ baudRate: SERIAL_SETUP_BAUD });
  try {
    await port.setSignals?.({ dataTerminalReady: false, requestToSend: false });
  } catch {
    // Not every adapter lets us; the status retries cover a restart.
  }
  const reader = port.readable!.getReader();
  const writer = port.writable!.getWriter();
  const enc = new TextEncoder();
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    serial?.removeEventListener("disconnect", onDisconnect);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
    await writer.close().catch(() => undefined);
    try {
      writer.releaseLock();
    } catch {
      // already released
    }
    await port.close().catch(() => undefined);
  };
  const link = new LineLink((text) => writer.write(enc.encode(text)), release);
  const onDisconnect = (e: Event) => {
    const target = (e as Event & { port?: unknown }).port ?? e.target;
    if (target === port) link.lost();
  };
  serial?.addEventListener("disconnect", onDisconnect);
  void (async () => {
    const dec = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) link.feed(dec.decode(value, { stream: true }));
      }
    } catch {
      // read error: the cable went
    }
    if (!released) link.lost();
  })();
  return link;
}

/** The port openUsb picked last, and what it said it is: the firmware installer uses it, and reopenUsb finds it again. */
let picked: { port: SerialPortLike; info: UsbPortInfo } | null = null;

/**
 * Asks the person to pick the Clicker's port and remembers it, without opening it (the firmware installer opens it
 * itself). Call it straight from a click (the browser needs that). Throws UsbCancelled when nothing was picked.
 */
export async function pickUsbPort(): Promise<SerialPortLike> {
  const serial = webSerial();
  if (!serial) throw new Error("no Web Serial");
  let port: SerialPortLike;
  try {
    port = await serial.requestPort({ filters: CLICKER_USB_FILTERS });
  } catch (e) {
    if (e instanceof DOMException && (e.name === "NotFoundError" || e.name === "AbortError")) throw new UsbCancelled();
    throw e;
  }
  picked = { port, info: portInfo(port) };
  return port;
}

/** Asks the person to pick the Clicker's port, then opens it. Call it straight from a click (the browser needs that). */
export async function openUsb(): Promise<SetupLink> {
  const port = await pickUsbPort();
  return openSerialLink(port, webSerial());
}

function portInfo(port: SerialPortLike): UsbPortInfo {
  try {
    return port.getInfo?.() ?? {};
  } catch {
    return {};
  }
}

/**
 * The port openUsb picked, for the firmware installer. Close the setup link on it first: that releases the port.
 * Null before anything was picked.
 */
export const usbPort = (): SerialPortLike | null => picked?.port ?? null;

/**
 * Opens the picked Keyboard again after it restarted. Its built-in USB may disconnect and come back as a new port
 * object, so look among the ports this page may use for the same USB vendor and product (the same object first), and
 * keep trying every `everyMs` until `timeoutMs`. The first try waits `firstMs`, so a port that is about to drop off the
 * bus isn't opened just before it goes. Throws when it never comes back.
 */
export async function reopenUsb(timeoutMs: number, { everyMs = 500, firstMs = 1_000, serial = webSerial() }:
  { everyMs?: number; firstMs?: number; serial?: SerialLike | null } = {}): Promise<SetupLink> {
  if (!serial || !picked) throw new Error("nothing to reopen");
  const want = picked;
  const until = Date.now() + timeoutMs;
  let lastError: unknown = new Error("not back");
  if (firstMs > 0) await new Promise((r) => setTimeout(r, firstMs));
  for (;;) {
    let ports: SerialPortLike[] = [];
    try {
      ports = (await serial.getPorts?.()) ?? [want.port];
    } catch {
      ports = [want.port];
    }
    const same = (p: SerialPortLike) => {
      const i = portInfo(p);
      return i.usbVendorId === want.info.usbVendorId && i.usbProductId === want.info.usbProductId;
    };
    const candidates = [...ports.filter((p) => p === want.port), ...ports.filter((p) => p !== want.port && same(p))];
    for (const port of candidates) {
      try {
        const link = await openSerialLink(port, serial);
        picked = { port, info: portInfo(port) };
        return link;
      } catch (e) {
        lastError = e;
      }
    }
    if (Date.now() + everyMs > until) throw lastError instanceof Error ? lastError : new Error("not back");
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

/**
 * The picked Keyboard's port as it is now, without opening it: the same object when the page still has it, else one
 * with the same USB ids (it came back as a new object after dropping off). Looks every 250 ms for up to `timeoutMs`.
 */
export async function findUsbPort(timeoutMs: number, serial: SerialLike | null = webSerial()): Promise<SerialPortLike | null> {
  if (!picked) return null;
  const want = picked;
  const until = Date.now() + timeoutMs;
  for (;;) {
    let ports: SerialPortLike[] = [];
    try {
      ports = (await serial?.getPorts?.()) ?? [want.port];
    } catch {
      ports = [want.port];
    }
    const found = ports.find((p) => p === want.port) ?? ports.find((p) => {
      const i = portInfo(p);
      return i.usbVendorId === want.info.usbVendorId && i.usbProductId === want.info.usbProductId;
    });
    if (found) {
      picked = { port: found, info: portInfo(found) };
      return found;
    }
    if (Date.now() + 250 > until) return null;
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Forgets the picked port (tests). */
export function forgetUsbPort() {
  picked = null;
}

// ── Which opener the page uses ────────────────────────────────────────────────────────────────────────────────────
// Web Serial by default; the dev simulator (and tests) put a simulated Clicker here instead, optionally with its own
// firmware installer (latest version, install, reopen after the restart) and shorter waits for tests.
export type UsbOpener = { open: () => Promise<SetupLink>; firmware?: UsbFirmware | null; timing?: Partial<UsbTiming> };
let opener: UsbOpener | null = null;

export function setUsbOpener(o: UsbOpener | (() => Promise<SetupLink>) | null) {
  opener = typeof o === "function" ? { open: o } : o;
}

/** Whether this page can reach a Clicker over USB at all. */
export const usbSupported = () => !!opener || !!webSerial();

export const openClickerLink = (): Promise<SetupLink> => (opener ? opener.open() : openUsb());

/** The opener's waits, when it has its own (tests). */
export const usbOpenerTiming = (): Partial<UsbTiming> | undefined => opener?.timing;

/** The opener's own firmware source: undefined when the page uses Web Serial (flash.ts then uses the hub's). */
export const usbFirmwareOverride = (): UsbFirmware | null | undefined => (opener ? (opener.firmware ?? null) : undefined);

export type { SerialSetupStatus };
