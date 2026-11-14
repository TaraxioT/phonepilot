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
  // ── fw ≥ CLICKER_FEATURES_FW (0.3.0) only; the hub never sends these to older firmware (which acks bad_command). ──
  /**
   * Picks the phone the Clicker serves. The Clicker drops every other connection and accepts only the bond recorded for
   * this phone (whitelist + filtered advertising), so two phones of the same kind can share it. A phoneId the Clicker
   * has no bond for yet opens advertising to new bonds: the next new bond is recorded for this phoneId (also when the
   * phone never sends a setup `claim`, e.g. an iPhone pairing in Settings). null = no filter (any bond, plus new ones).
   * The mode (touch / abs_mouse) is still set with set_mode; send set_mode first when the kind changes.
   * keep (optional): every phone id the server still has attached to this Clicker; the Clicker forgets its bond records
   * for any other id, so a handset re-added under a new id (after "clear phones") isn't held by its deleted id.
   */
  z.object({ op: z.literal("select_phone"), phoneId: z.string().min(1).max(40).nullable(),
    keep: z.array(z.string().min(1).max(40)).max(16).optional() }),
  /**
   * What only the hub knows, for the Clicker's screen and LEDs. Sent on run events and phone switches, throttled
   * (≤ 2/s). Text is printable ASCII (the screen font); the hub transliterates names.
   */
  /* phoneId (optional; fw ≥ 0.3.2 uses it): the phone `phone` names. The Clicker shows the name only while that exact
     phone is its connected Bluetooth peer; otherwise it shows no name (live or nothing, never stale). */
  z.object({ op: z.literal("ui"), phone: z.string().max(24).regex(/^[\x20-\x7E]*$/), phoneId: z.string().min(1).max(40).optional(),
    run: z.enum(["idle", "working", "done", "failed"]), task: z.string().max(64).regex(/^[\x20-\x7E]*$/).optional(),
    step: z.number().int().min(0).max(999).optional() }),
  /**
   * Overrides the detected hardware (stored in NVS, applied after a restart): screen I2C pins/address, or no screen;
   * an external WS2812 LED on a free pin. Omitted fields keep their stored value.
   */
  z.object({ op: z.literal("set_hw"), screen: z.boolean().optional(), sda: z.number().int().min(0).max(48).optional(),
    scl: z.number().int().min(0).max(48).optional(), i2cAddr: z.union([z.literal(0x3c), z.literal(0x3d)]).optional(),
    led: z.enum(["none", "ws2812"]).optional(), ledPin: z.number().int().min(0).max(48).optional() }),
]);
export const CmdEnvelope = z.object({ t: z.literal("cmd"), id: z.string().length(26), cmd: DeviceCommand });
export const AckError = z.enum(["busy", "bad_command", "ble_disconnected", "unsupported_in_mode", "paused", "timeout", "internal"]);
export const DeviceAck = z.object({ t: z.literal("ack"), id: z.string(), ok: z.boolean(), err: AckError.optional(), durMs: z.number().int().nonnegative() });
/** Hardware the Clicker detected at boot (or was told with set_hw). screen null = no screen found. */
export const ClickerHw = z.object({
  screen: z.object({ sda: z.number().int(), scl: z.number().int(), addr: z.number().int(), w: z.number().int(), h: z.number().int() }).nullable(),
  led: z.enum(["none", "ws2812"]), ledPin: z.number().int().optional() });
export const BridgeHello = z.object({ t: z.literal("hello"), role: z.literal("bridge"), fw: z.string(), rigId: z.string(),
  mac: z.string(), mode: PointerMode, bleConnected: z.boolean(), freeHeap: z.number().int(),
  // fw ≥ 0.3.0 (all optional, so older hellos stay valid):
  /** Bluetooth name without the mode suffix, e.g. "Clicker-F429". */
  name: z.string().max(32).optional(),
  hw: ClickerHw.optional(),
  /** Phone ids the Clicker holds a bond for (from setup `claim` or select_phone), any mode. */
  phones: z.array(z.string().max(40)).max(16).optional(),
  /** The phone select_phone picked (null = no filter). */
  activePhone: z.string().max(40).nullable().optional(),
  /** Phone id of the connected peer, when it is known. */
  peerPhone: z.string().max(40).nullable().optional() });
/**
 * phone_claimed (fw ≥ 0.3.0): a bond was recorded for a phone; detail = phoneId.
 * button (fw ≥ 0.3.0): the B button; detail = "pair_on" | "pair_off" | "status" (fw ≥ 0.3.2; 0.3.0–0.3.1 sent "short" | "long").
 */
export const BridgeEvent = z.object({ t: z.literal("evt"), kind: z.enum(["ble_connected", "ble_disconnected", "mode_changed", "ota_progress", "error",
  "phone_claimed", "button"]), detail: z.string().optional() });

/** First firmware with select_phone, setup claim, ui, set_hw, and AccessorySetupKit-friendly advertising. */
export const CLICKER_FEATURES_FW = "0.3.0";
/** True when dotted version `fw` ≥ `min` (missing parts = 0, non-numeric parts = 0; undefined fw = false). */
export function fwAtLeast(fw: string | undefined | null, min: string): boolean {
  if (!fw) return false;
  const a = fw.split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  const b = min.split(".").map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length, 3); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}
/** What a Clicker running `fw` can do. Older firmware: Android ↔ iPhone switching (set_mode) and guided iPhone pairing. */
export const ClickerFeatures = z.object({
  /** select_phone: two phones of the same kind can share the Clicker. */
  selectPhone: z.boolean(),
  /** The `ui` command (screen / LEDs). */
  ui: z.boolean(),
  /** In-app iPhone attach with AccessorySetupKit (setup service advertised in every mode + setup claim). */
  iosAttach: z.boolean(),
});
export function clickerFeatures(fw: string | undefined | null): z.infer<typeof ClickerFeatures> {
  const ok = fwAtLeast(fw, CLICKER_FEATURES_FW);
  return { selectPhone: ok, ui: ok, iosAttach: ok };
}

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
export type ClickerHw = z.infer<typeof ClickerHw>;
export type ClickerFeatures = z.infer<typeof ClickerFeatures>;
