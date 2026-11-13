// Lane C. Frame bytes: base64 ⇄ bytes, landscape check, R2 storage at frames/<rigId>/<yyyymmdd>/<ulid>.jpg.
import { type Frame, type FrameMeta, type FrameResponse, HubError, MAX_JPEG_BYTES } from "@esp-auto/contracts";
import { ulid } from "ulid";

/** Default wait for a frame beyond settleMs. */
export const FRAME_BASE_MS = 5000;

export function decodeBase64(b64: string): Uint8Array {
  let bin: string;
  try { bin = atob(b64); } catch { throw new HubError("internal", "frame jpegB64 is not base64"); }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function encodeBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Portrait only in v1: pointer actions on a landscape frame fail with landscape_unsupported (enforced by @esp-auto/core). */
export const isLandscape = (f: { w: number; h: number }): boolean => f.w > f.h;

export function frameKey(rigId: string, at: Date = new Date(), id: string = ulid()): string {
  const day = at.toISOString().slice(0, 10).replace(/-/g, "");
  return `frames/${rigId}/${day}/${id}.jpg`;
}

/** Decodes, size-checks and stores a phone's frame in R2. */
export async function storeFrame(bucket: R2Bucket, rigId: string, res: FrameResponse, now = Date.now()): Promise<Frame> {
  const jpeg = decodeBase64(res.jpegB64);
  if (jpeg.byteLength > MAX_JPEG_BYTES) throw new HubError("internal", `frame is ${jpeg.byteLength} bytes (max ${MAX_JPEG_BYTES})`);
  const key = frameKey(rigId, new Date(now));
  await bucket.put(key, jpeg, {
    httpMetadata: { contentType: "image/jpeg" },
    customMetadata: { rigId, w: String(res.w), h: String(res.h), ts: String(res.ts) },
  });
  const frame: Frame = { ts: res.ts, w: res.w, h: res.h, ocr: res.ocr, frameKey: key, jpeg };
  if (res.a11y !== undefined) frame.a11y = res.a11y;
  if (res.pointer !== undefined) frame.pointer = res.pointer;
  if (res.fg !== undefined) frame.fg = res.fg;
  if (res.hidden !== undefined) frame.hidden = res.hidden;
  return frame;
}

export function frameMeta(f: Frame): FrameMeta {
  const { jpeg: _jpeg, ...meta } = f;
  return meta;
}
