// Worker ⇄ bridge, JSON text frames over WSS.
// Keepalive: the bridge sends the text "ping" every 20 s; the DO auto-responds "pong" (setWebSocketAutoResponse).
import { z } from "zod";

export const Norm = z.number().min(0).max(1);
export const PointerMode = z.enum(["touch", "abs_mouse", "rel_mouse"]);
export const Mod = z.enum(["CTRL", "SHIFT", "ALT", "GUI"]);
export const NamedKey = z.enum(["ENTER", "TAB", "ESC", "BACKSPACE", "DELETE", "SPACE", "UP", "DOWN", "LEFT", "RIGHT", "HOME", "END", "PAGE_UP", "PAGE_DOWN"]);
export const KeyName = z.union([NamedKey, z.string().regex(/^[\x20-\x7E]$/)]);
export const ConsumerUsage = z.enum(["HOME", "BACK", "SEARCH", "VOL_UP", "VOL_DOWN", "MUTE", "PLAY_PAUSE", "NEXT", "PREV", "EJECT"]);
/** HID consumer usage ids the firmware sends for each ConsumerUsage. */
export const CONSUMER_USAGE_IDS: Record<z.infer<typeof ConsumerUsage>, number> = {
  HOME: 0x0223, BACK: 0x0224, SEARCH: 0x0221, VOL_UP: 0x00e9, VOL_DOWN: 0x00ea,
  MUTE: 0x00e2, PLAY_PAUSE: 0x00cd, NEXT: 0x00b5, PREV: 0x00b6, EJECT: 0x00b8,
};

export const DeviceCommand = z.discriminatedUnion("op", [
  z.object({ op: z.literal("tap"), x: Norm, y: Norm, holdMs: z.number().int().min(20).max(2000).default(60) }),
  z.object({ op: z.literal("long_press"), x: Norm, y: Norm, holdMs: z.number().int().min(300).max(5000).default(800) }),
  z.object({ op: z.literal("swipe"), x1: Norm, y1: Norm, x2: Norm, y2: Norm,
    durationMs: z.number().int().min(50).max(3000).default(300), steps: z.number().int().min(2).max(100).default(20) }),
  z.object({ op: z.literal("type"), text: z.string().min(1).max(512).regex(/^[\x20-\x7E\n]+$/),
    charDelayMs: z.number().int().min(5).max(200).default(25) }),
  z.object({ op: z.literal("key"), key: KeyName, mods: z.array(Mod).max(4).default([]) }),
  z.object({ op: z.literal("consumer"), usage: ConsumerUsage }),
  z.object({ op: z.literal("release_all") }),
  z.object({ op: z.literal("set_mode"), mode: PointerMode }),
  z.object({ op: z.literal("set_rel_calibration"), countsPerUnitX: z.number().positive(), countsPerUnitY: z.number().positive() }),
  z.object({ op: z.literal("ota"), url: z.string().url().startsWith("https://"), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ op: z.literal("status") }),
]);
export const CmdEnvelope = z.object({ t: z.literal("cmd"), id: z.string().length(26), cmd: DeviceCommand });
export const AckError = z.enum(["busy", "bad_command", "ble_disconnected", "unsupported_in_mode", "paused", "timeout", "internal"]);
export const DeviceAck = z.object({ t: z.literal("ack"), id: z.string(), ok: z.boolean(), err: AckError.optional(), durMs: z.number().int().nonnegative() });
export const BridgeHello = z.object({ t: z.literal("hello"), role: z.literal("bridge"), fw: z.string(), rigId: z.string(),
  mac: z.string(), mode: PointerMode, bleConnected: z.boolean(), freeHeap: z.number().int() });
export const BridgeEvent = z.object({ t: z.literal("evt"), kind: z.enum(["ble_connected", "ble_disconnected", "mode_changed", "ota_progress", "error"]), detail: z.string().optional() });

export type Norm = z.infer<typeof Norm>;
export type PointerMode = z.infer<typeof PointerMode>;
export type Mod = z.infer<typeof Mod>;
export type NamedKey = z.infer<typeof NamedKey>;
export type KeyName = z.infer<typeof KeyName>;
export type ConsumerUsage = z.infer<typeof ConsumerUsage>;
export type DeviceCommand = z.infer<typeof DeviceCommand>;
/** Input shape (defaults optional) — use when constructing commands. */
export type DeviceCommandInput = z.input<typeof DeviceCommand>;
export type CmdEnvelope = z.infer<typeof CmdEnvelope>;
export type AckError = z.infer<typeof AckError>;
export type DeviceAck = z.infer<typeof DeviceAck>;
export type BridgeHello = z.infer<typeof BridgeHello>;
export type BridgeEvent = z.infer<typeof BridgeEvent>;
