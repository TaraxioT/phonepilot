// Worker ⇄ phone app, JSON text frames over WSS.
import { z } from "zod";
import { Norm } from "./device.js";

export const Platform = z.enum(["ios", "android"]);
export const OcrBox = z.object({ text: z.string(), x: Norm, y: Norm, w: Norm, h: Norm, conf: z.number().min(0).max(1) });
export const A11yNode = z.object({ id: z.string(), text: z.string().optional(), desc: z.string().optional(), cls: z.string(),
  clickable: z.boolean(), editable: z.boolean(), x: Norm, y: Norm, w: Norm, h: Norm,
  // State flags (Android). Absent = not applicable / false, so older phones and iOS stay valid.
  /** Present only on checkable nodes (checkboxes, switches, selectable photos): its checked state. */
  checked: z.boolean().optional(),
  /** true when the node is selected (tabs, chips, picked items). */
  selected: z.boolean().optional(),
  /** true when the node has input focus. */
  focused: z.boolean().optional(),
  /** true when the node is disabled (greyed out, not tappable). */
  disabled: z.boolean().optional() });
export const PhoneHello = z.object({ t: z.literal("hello"), role: z.literal("phone"), platform: Platform, appVer: z.string(), osVer: z.string(),
  screen: z.object({ w: z.number().int(), h: z.number().int() }), caps: z.object({ ocr: z.boolean(), a11y: z.boolean(), findPointer: z.boolean(), clipboard: z.boolean(),
    /** Android with the accessibility service: answers tree_req and wait_req, and settles frames on UI events (quietMs). */
    events: z.boolean().default(false),
    /** Can save the current screen to the phone's gallery (save_image_req). */
    saveImage: z.boolean().default(false),
    /** Can open an app by name itself (launch_req), no keyboard or app drawer needed. */
    launch: z.boolean().default(false),
    /** Answers wake_req and sends `state` messages (Android): it can turn its own screen on and keep it on. */
    wake: z.boolean().default(false) }) });
export const FrameOptions = z.object({ maxSide: z.number().int().min(256).max(1600).default(1024), quality: z.number().min(0.3).max(0.95).default(0.7),
  ocr: z.boolean().default(true), a11y: z.boolean().default(true), settleMs: z.number().int().min(0).max(3000).default(300),
  /**
   * Event-driven settle (phones with caps.events): capture once no accessibility event arrived for quietMs, at most
   * maxSettleMs after the request. 0 = the fixed settleMs wait, which phones without events always use.
   */
  quietMs: z.number().int().min(0).max(1000).default(0), maxSettleMs: z.number().int().min(0).max(5000).default(1500),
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

// ── Tree-first observation and phone-side waits (Android, caps.events). No image is captured, encoded or stored. ──
/** Settle options shared by tree_req and wait_req: answer once the UI was quiet for quietMs, at most maxSettleMs. */
export const TreeOptions = z.object({ quietMs: z.number().int().min(0).max(1000).default(150),
  maxSettleMs: z.number().int().min(0).max(5000).default(1500) });
/** The accessibility tree only. w/h = screen size in px (node boxes are normalised, as in frames). */
export const TreeSnapshot = z.object({ ts: z.number().int(), w: z.number().int(), h: z.number().int(), a11y: z.array(A11yNode),
  fg: z.string().max(200).optional(),
  /** False when maxSettleMs ran out while the UI was still changing (video, timers, animations). */
  settled: z.boolean() });
export const TreeRequest = TreeOptions.extend({ t: z.literal("tree_req"), id: z.string() });
export const TreeResponse = TreeSnapshot.extend({ t: z.literal("tree"), id: z.string() });
/**
 * Waits on the phone until a node's text or description contains `text` (case-insensitive, whitespace collapsed), or
 * until none does with absent: true. Re-checked on every accessibility event, so there is no polling. On a hit the phone
 * still settles (quietMs/maxSettleMs) before answering. hit: false = timeoutMs ran out; `tree` is then the last tree.
 */
export const WaitRequest = TreeOptions.extend({ t: z.literal("wait_req"), id: z.string(), text: z.string().min(1).max(200),
  absent: z.boolean().default(false), timeoutMs: z.number().int().min(0).max(60_000).default(10_000) });
export const WaitResponse = z.object({ t: z.literal("wait"), id: z.string(), hit: z.boolean(), tree: TreeSnapshot });
/** tree_req / wait_req failed: no_tree = the accessibility service is off. */
export const TreeError = z.object({ t: z.literal("tree_err"), id: z.string(), err: z.enum(["no_tree", "internal"]) });
/** Saves the current screen at full resolution to the gallery (Android: Pictures/Screenshots via MediaStore). */
export const SaveImageRequest = z.object({ t: z.literal("save_image_req"), id: z.string() });
export const SaveImageResponse = z.object({ t: z.literal("save_image"), id: z.string(), ok: z.boolean(),
  /** File name as the gallery shows it, when ok. */
  name: z.string().max(200).optional(),
  err: z.enum(["not_broadcasting", "internal"]).optional() });

// ── Opening apps directly (Android, caps.launch) ──
/** Opens an app by its launcher label (case-insensitive; exact, then prefix, then contains) or by package name. */
export const LaunchRequest = z.object({ t: z.literal("launch_req"), id: z.string(), name: z.string().min(1).max(100) });
export const LaunchCandidate = z.object({ label: z.string().max(100), pkg: z.string().max(200) });
export const LaunchResponse = z.object({ t: z.literal("launch"), id: z.string(), ok: z.boolean(),
  /** The app that was opened, when ok. */
  pkg: z.string().max(200).optional(), label: z.string().max(100).optional(),
  /** not_found: no launcher app matches · ambiguous: several match equally well (see candidates) · internal. */
  err: z.enum(["not_found", "ambiguous", "internal"]).optional(),
  candidates: z.array(LaunchCandidate).max(8).optional() });

// ── Unattended phones ("unattended", 2026-11-25): screen state, waking ──
/**
 * phone → hub (caps.wake), right after the hello and again on every change. screenOn = the display is on; locked = the
 * lock screen is up; secure = a PIN / pattern / password is set (so `locked` needs the unlock code). A phone that never
 * sends it has an unknown screen state (the iPhone app: its only socket lives in the screen-sharing extension).
 */
export const PhoneState = z.object({ t: z.literal("state"), screenOn: z.boolean(), locked: z.boolean(), secure: z.boolean().optional() });
/**
 * hub → phone (caps.wake): turn the screen on, bring up the unlock prompt when the phone is locked, and keep the screen
 * on until keepAwakeS seconds after this message (0 = let it time out as usual). Sent again while someone is using the
 * phone, so the deadline keeps moving. The answer says how it ended; `state` messages follow as things change.
 */
export const WakeRequest = z.object({ t: z.literal("wake_req"), id: z.string(), keepAwakeS: z.number().int().min(0).max(3600).default(120),
  /**
   * false = keep-awake only: move the deadline (0 releases it) and change nothing else. The phone must not turn a dark
   * screen on and must not bring up the unlock prompt. This is what a hub sends while someone is merely watching or
   * using a phone that is already on, so a phone that was locked on purpose stays locked. Default true = really wake.
   */
  wake: z.boolean().default(true) });
export const WakeResponse = z.object({ t: z.literal("wake"), id: z.string(), ok: z.boolean(), screenOn: z.boolean(), locked: z.boolean() });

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
export type TreeOptions = z.infer<typeof TreeOptions>;
export type TreeSnapshot = z.infer<typeof TreeSnapshot>;
export type TreeRequest = z.infer<typeof TreeRequest>;
export type TreeResponse = z.infer<typeof TreeResponse>;
export type WaitRequest = z.infer<typeof WaitRequest>;
export type WaitResponse = z.infer<typeof WaitResponse>;
export type TreeError = z.infer<typeof TreeError>;
export type SaveImageRequest = z.infer<typeof SaveImageRequest>;
export type SaveImageResponse = z.infer<typeof SaveImageResponse>;
export type LaunchRequest = z.infer<typeof LaunchRequest>;
export type LaunchCandidate = z.infer<typeof LaunchCandidate>;
export type LaunchResponse = z.infer<typeof LaunchResponse>;
export type PhoneState = z.infer<typeof PhoneState>;
export type WakeRequest = z.infer<typeof WakeRequest>;
export type WakeResponse = z.infer<typeof WakeResponse>;
export type Frame = Omit<z.infer<typeof FrameResponse>, "t" | "id" | "jpegB64"> & { frameKey: string; jpeg: Uint8Array };
