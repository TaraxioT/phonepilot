// Worker ⇄ phone app, JSON text frames over WSS.
import { z } from "zod";
import { Norm } from "./device.js";

export const Platform = z.enum(["ios", "android"]);
export const OcrBox = z.object({ text: z.string(), x: Norm, y: Norm, w: Norm, h: Norm, conf: z.number().min(0).max(1) });
export const A11yNode = z.object({ id: z.string(), text: z.string().optional(), desc: z.string().optional(), cls: z.string(),
  clickable: z.boolean(), editable: z.boolean(), x: Norm, y: Norm, w: Norm, h: Norm });
export const PhoneHello = z.object({ t: z.literal("hello"), role: z.literal("phone"), platform: Platform, appVer: z.string(), osVer: z.string(),
  screen: z.object({ w: z.number().int(), h: z.number().int() }), caps: z.object({ ocr: z.boolean(), a11y: z.boolean(), findPointer: z.boolean(), clipboard: z.boolean() }) });
export const FrameOptions = z.object({ maxSide: z.number().int().min(256).max(1600).default(1024), quality: z.number().min(0.3).max(0.95).default(0.7),
  ocr: z.boolean().default(true), a11y: z.boolean().default(true), settleMs: z.number().int().min(0).max(3000).default(300),
  findPointer: z.object({ rgb: z.tuple([z.number().int(), z.number().int(), z.number().int()]), tolerance: z.number().int().max(128) }).optional() });
export const FrameRequest = FrameOptions.extend({ t: z.literal("frame_req"), id: z.string() });
export const FrameResponse = z.object({ t: z.literal("frame"), id: z.string(), ts: z.number().int(), w: z.number().int(), h: z.number().int(),
  jpegB64: z.string(), ocr: z.array(OcrBox), a11y: z.array(A11yNode).optional(), pointer: z.object({ x: Norm, y: Norm }).nullable().optional(),
  /** Foreground app (Android package / iOS bundle id) when the phone knows it. */
  fg: z.string().max(200).optional(),
  /** True when the image is blank because the foreground app hides itself from screen sharing; use `a11y` instead. */
  hidden: z.boolean().optional() });
export const FrameError = z.object({ t: z.literal("frame_err"), id: z.string(), err: z.enum(["not_broadcasting", "too_large", "internal"]) });
/** Android only. */
export const ClipboardSet = z.object({ t: z.literal("clipboard_set"), id: z.string(), text: z.string().max(4000) });
export const PhoneAck = z.object({ t: z.literal("ack"), id: z.string(), ok: z.boolean() });

/** Max JPEG payload in bytes (stays under the 1 MiB Workers WebSocket message limit after base64). */
export const MAX_JPEG_BYTES = 512 * 1024;

export type Platform = z.infer<typeof Platform>;
export type OcrBox = z.infer<typeof OcrBox>;
export type A11yNode = z.infer<typeof A11yNode>;
export type PhoneHello = z.infer<typeof PhoneHello>;
export type FrameOptions = z.infer<typeof FrameOptions>;
export type FrameRequest = z.infer<typeof FrameRequest>;
export type FrameResponse = z.infer<typeof FrameResponse>;
export type FrameError = z.infer<typeof FrameError>;
export type ClipboardSet = z.infer<typeof ClipboardSet>;
export type PhoneAck = z.infer<typeof PhoneAck>;
export type Frame = Omit<z.infer<typeof FrameResponse>, "t" | "id" | "jpegB64"> & { frameKey: string; jpeg: Uint8Array };
