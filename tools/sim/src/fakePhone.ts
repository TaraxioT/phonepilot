// Fake phone app: answers frame_req by cycling through dir/*.jpg with OCR from the matching *.ocr.json.
// CLI: sim-phone --url … --rig ID --token T --platform ios|android --frames ./dir
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ClipboardSet, FrameError, FrameRequest, FrameResponse, MAX_JPEG_BYTES, OcrBox, PhoneAck, PhoneHello, Platform } from "@esp-auto/contracts";
import type { WebSocket } from "ws";
import { connect, isMain, sleep } from "./connect.js";

export interface FakePhoneOptions {
  url: string;
  rig: string;
  token: string;
  platform: Platform;
  frames: string;
  log?: (line: string) => void;
}

export interface FakePhone {
  ws: WebSocket;
  clipboard: string | null;
  close(): Promise<void>;
}

interface SimFrame { jpeg: Buffer; w: number; h: number; ocr: OcrBox[] }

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
    return { jpeg, ...jpegSize(jpeg), ocr };
  });
}

export async function startFakePhone(o: FakePhoneOptions): Promise<FakePhone> {
  const log = o.log ?? ((l: string) => process.stdout.write(`${l}\n`));
  const frames = loadFrames(o.frames);
  const ws = await connect(o.url, "phone", o.rig, o.token);
  const state: FakePhone = { ws, clipboard: null, close: async () => {} };
  let next = 0;
  const send = (msg: unknown) => ws.send(JSON.stringify(msg));

  const first = frames[0]!;
  const scale = o.platform === "ios" ? 2622 / first.h : 3200 / first.h; // report native-ish screen size
  send(PhoneHello.parse({ t: "hello", role: "phone", platform: o.platform, appVer: "sim-0.1.0", osVer: o.platform === "ios" ? "27.0.1" : "16",
    screen: { w: Math.round(first.w * scale), h: Math.round(first.h * scale) },
    caps: { ocr: true, a11y: false, findPointer: false, clipboard: o.platform === "android" } }));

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
        ocr: req.data.ocr ? f.ocr : [], pointer: null });
      log(JSON.stringify({ frame: req.data.id, w: f.w, h: f.h, bytes: f.jpeg.byteLength }));
      send(res);
      return;
    }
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
  } });
  if (!values.url || !values.rig || !values.token || !values.platform || !values.frames) {
    console.error("usage: sim-phone --url … --rig ID --token T --platform ios|android --frames ./dir");
    process.exit(2);
  }
  const phone = await startFakePhone({ url: values.url, rig: values.rig, token: values.token,
    platform: Platform.parse(values.platform), frames: values.frames });
  phone.ws.on("close", (code) => { console.error(`closed ${code}`); process.exit(1); });
}
