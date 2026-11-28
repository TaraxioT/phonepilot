// Fake phone app: answers frame_req by cycling through dir/*.jpg with OCR from the matching *.ocr.json.
// With events (Android only) it also answers tree_req, wait_req, save_image_req and launch_req like the Android app with
// its accessibility service on: the tree is dir/*.a11y.json, or the OCR boxes as text nodes when there is none. A launch
// brings the app to the front: later trees report its package as `fg`.
// CLI: sim-phone --url … --rig ID --token T --platform ios|android --frames ./dir [--events]
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  A11yNode, ClipboardSet, FrameError, FrameRequest, FrameResponse, type LaunchCandidate, LaunchRequest, LaunchResponse, MAX_JPEG_BYTES, OcrBox,
  PhoneAck, PhoneHello, Platform, SaveImageRequest, SaveImageResponse, TreeError, TreeRequest, TreeResponse, type TreeSnapshot, WaitRequest,
  WaitResponse,
} from "@phonepilot/contracts";
import type { WebSocket } from "ws";
import { connect, isMain, sleep } from "./connect.js";

export interface FakePhoneOptions {
  url: string;
  rig: string;
  token: string;
  platform: Platform;
  frames: string;
  /** Android only: answer tree_req / wait_req / save_image_req (caps.events, caps.saveImage). Default false. */
  events?: boolean;
  /** Longest phone-side wait the fake really sleeps on a miss (default: the request's timeoutMs). */
  maxWaitMs?: number;
  /** Launcher apps launch_req can open (with events). Default: DEFAULT_APPS. */
  apps?: LaunchCandidate[];
  log?: (line: string) => void;
}

export interface FakePhone {
  ws: WebSocket;
  clipboard: string | null;
  /** File names of screenshots "saved to the gallery" by save_image_req. */
  saved: string[];
  /** Packages opened by launch_req, in order. */
  launched: string[];
  /** The foreground app trees report: the launcher until a launch_req opens an app. */
  fg: string;
  close(): Promise<void>;
}

interface SimFrame { jpeg: Buffer; w: number; h: number; ocr: OcrBox[]; a11y: A11yNode[] }

/** OCR boxes as plain text nodes, for frame directories without *.a11y.json. */
function ocrNodes(ocr: OcrBox[]): A11yNode[] {
  return ocr.map((b, i) => ({ id: `ocr${i}`, text: b.text, cls: "android.widget.TextView", clickable: false, editable: false, x: b.x, y: b.y, w: b.w, h: b.h }));
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export const DEFAULT_APPS: LaunchCandidate[] = [{ label: "WhatsApp", pkg: "com.whatsapp" }, { label: "WhatsApp Business", pkg: "com.whatsapp.w4b" },
  { label: "Settings", pkg: "com.android.settings" }, { label: "Chrome", pkg: "com.android.chrome" }, { label: "Gmail", pkg: "com.google.android.gm" }];

/**
 * The Android app's launch match (contracts LaunchRequest): the package name, else the launcher label case-insensitively,
 * exact, then prefix, then contains; several equally good label matches are ambiguous.
 */
export function matchLaunch(apps: LaunchCandidate[], name: string): { app: LaunchCandidate } | { err: "not_found" } | { err: "ambiguous"; candidates: LaunchCandidate[] } {
  const q = norm(name);
  const byPkg = apps.find((a) => a.pkg.toLowerCase() === q);
  if (byPkg) return { app: byPkg };
  for (const test of [(l: string) => l === q, (l: string) => l.startsWith(q), (l: string) => l.includes(q)]) {
    const hits = apps.filter((a) => test(norm(a.label)));
    if (hits.length === 1) return { app: hits[0]! };
    if (hits.length > 1) return { err: "ambiguous", candidates: hits.slice(0, 8) };
  }
  return { err: "not_found" };
}
/** The Android app's WaitRequest match: a node's text or description contains the text. */
export function treeHas(a11y: A11yNode[], text: string): boolean {
  const q = norm(text);
  return a11y.some((n) => [n.text, n.desc].some((l) => l !== undefined && norm(l).includes(q)));
}

/** Reads width/height from the first JPEG SOF marker. */
export function jpegSize(buf: Buffer): { w: number; h: number } {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1]!;
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  throw new Error("no SOF marker");
}

export function loadFrames(dir: string): SimFrame[] {
  const jpgs = readdirSync(dir).filter((f) => f.endsWith(".jpg")).sort();
  if (!jpgs.length) throw new Error(`no .jpg frames in ${dir}`);
  return jpgs.map((f) => {
    const jpeg = readFileSync(join(dir, f));
    let ocr: OcrBox[] = [];
    try { ocr = OcrBox.array().parse(JSON.parse(readFileSync(join(dir, f.replace(/\.jpg$/, ".ocr.json")), "utf8"))); } catch { /* no OCR */ }
    let a11y: A11yNode[] | null = null;
    try { a11y = A11yNode.array().parse(JSON.parse(readFileSync(join(dir, f.replace(/\.jpg$/, ".a11y.json")), "utf8"))); } catch { /* no tree */ }
    return { jpeg, ...jpegSize(jpeg), ocr, a11y: a11y ?? ocrNodes(ocr) };
  });
}

export async function startFakePhone(o: FakePhoneOptions): Promise<FakePhone> {
  const log = o.log ?? ((l: string) => process.stdout.write(`${l}\n`));
  const frames = loadFrames(o.frames);
  const ws = await connect(o.url, "phone", o.rig, o.token);
  const launcher = o.platform === "android" ? "com.android.launcher3" : "com.apple.springboard";
  const state: FakePhone = { ws, clipboard: null, saved: [], launched: [], fg: launcher, close: async () => {} };
  let next = 0;
  const send = (msg: unknown) => ws.send(JSON.stringify(msg));
  const events = o.events === true && o.platform === "android";

  const first = frames[0]!;
  const scale = o.platform === "ios" ? 2622 / first.h : 3200 / first.h; // report native-ish screen size
  const screen = { w: Math.round(first.w * scale), h: Math.round(first.h * scale) };
  send(PhoneHello.parse({ t: "hello", role: "phone", platform: o.platform, appVer: "sim-0.1.0", osVer: o.platform === "ios" ? "27.0.1" : "16",
    screen, caps: { ocr: true, a11y: events, findPointer: false, clipboard: o.platform === "android", events, saveImage: events, launch: events } }));
  const snapshot = (f: SimFrame): TreeSnapshot => ({ ts: Date.now(), w: screen.w, h: screen.h, a11y: f.a11y, fg: state.fg, settled: true });

  /** Answers tree_req / wait_req / save_image_req / launch_req; false when `raw` is none of them. */
  async function onEventRequest(raw: unknown): Promise<boolean> {
    const launch = LaunchRequest.safeParse(raw);
    if (launch.success) {
      const { id, name } = launch.data;
      if (!events) {
        send(LaunchResponse.parse({ t: "launch", id, ok: false, err: "internal" }));
        return true;
      }
      const m = matchLaunch(o.apps ?? DEFAULT_APPS, name);
      if ("app" in m) {
        state.fg = m.app.pkg;
        state.launched.push(m.app.pkg);
        send(LaunchResponse.parse({ t: "launch", id, ok: true, pkg: m.app.pkg, label: m.app.label }));
      } else {
        send(LaunchResponse.parse({ t: "launch", id, ok: false, err: m.err, ...(m.err === "ambiguous" ? { candidates: m.candidates } : {}) }));
      }
      log(JSON.stringify({ launch: name, ...("app" in m ? { pkg: m.app.pkg } : { err: m.err }) }));
      return true;
    }
    const save = SaveImageRequest.safeParse(raw);
    if (save.success) {
      const { id } = save.data;
      const name = `Screenshot_sim_${state.saved.length + 1}.jpg`;
      if (events) state.saved.push(name);
      send(SaveImageResponse.parse(events ? { t: "save_image", id, ok: true, name } : { t: "save_image", id, ok: false, err: "internal" }));
      return true;
    }
    const tree = TreeRequest.safeParse(raw);
    const wait = WaitRequest.safeParse(raw);
    if (!tree.success && !wait.success) return false;
    if (!events) {
      send(TreeError.parse({ t: "tree_err", id: tree.success ? tree.data.id : wait.data!.id, err: "no_tree" }));
      return true;
    }
    if (tree.success) {
      await sleep(tree.data.quietMs);
      send(TreeResponse.parse({ t: "tree", id: tree.data.id, ...snapshot(frames[next++ % frames.length]!) }));
      return true;
    }
    const w = wait.data!;
    // Each frame stands for the screen after one more accessibility event; the first that satisfies the wait answers it.
    for (let i = 0; i < frames.length; i++) {
      const f = frames[(next + i) % frames.length]!;
      if (treeHas(f.a11y, w.text) !== w.absent) {
        next += i + 1;
        await sleep(w.quietMs);
        send(WaitResponse.parse({ t: "wait", id: w.id, hit: true, tree: snapshot(f) }));
        return true;
      }
    }
    await sleep(Math.min(w.timeoutMs, o.maxWaitMs ?? w.timeoutMs));
    send(WaitResponse.parse({ t: "wait", id: w.id, hit: false, tree: snapshot(frames[next % frames.length]!) }));
    return true;
  }

  ws.on("message", async (data, isBinary) => {
    if (isBinary) return;
    let raw: unknown;
    try { raw = JSON.parse(data.toString()); } catch { return; }
    const req = FrameRequest.safeParse(raw);
    if (req.success) {
      if (req.data.settleMs) await sleep(req.data.settleMs);
      const f = frames[next++ % frames.length]!;
      if (f.jpeg.byteLength > MAX_JPEG_BYTES) { send(FrameError.parse({ t: "frame_err", id: req.data.id, err: "too_large" })); return; }
      const res = FrameResponse.parse({ t: "frame", id: req.data.id, ts: Date.now(), w: f.w, h: f.h, jpegB64: f.jpeg.toString("base64"),
        ocr: req.data.ocr ? f.ocr : [], pointer: null, ...(events && req.data.a11y ? { a11y: f.a11y } : {}) });
      log(JSON.stringify({ frame: req.data.id, w: f.w, h: f.h, bytes: f.jpeg.byteLength }));
      send(res);
      return;
    }
    if (await onEventRequest(raw)) return;
    const clip = ClipboardSet.safeParse(raw);
    if (clip.success) {
      const ok = o.platform === "android";
      if (ok) state.clipboard = clip.data.text;
      send(PhoneAck.parse({ t: "ack", id: clip.data.id, ok }));
      return;
    }
    log(JSON.stringify({ warn: "unknown_message", raw }));
  });

  state.close = () => new Promise<void>((resolve) => {
    if (ws.readyState === ws.CLOSED) return resolve();
    ws.once("close", () => resolve());
    ws.close();
  });
  return state;
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: {
    url: { type: "string" }, rig: { type: "string" }, token: { type: "string" }, platform: { type: "string" }, frames: { type: "string" },
    events: { type: "boolean" },
  } });
  if (!values.url || !values.rig || !values.token || !values.platform || !values.frames) {
    console.error("usage: sim-phone --url … --rig ID --token T --platform ios|android --frames ./dir [--events]");
    process.exit(2);
  }
  const phone = await startFakePhone({ url: values.url, rig: values.rig, token: values.token,
    platform: Platform.parse(values.platform), frames: values.frames, ...(values.events ? { events: true } : {}) });
  phone.ws.on("close", (code) => { console.error(`closed ${code}`); process.exit(1); });
}
