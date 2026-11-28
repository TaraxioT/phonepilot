// Worker ⇄ bridge, JSON text frames over WSS.
// Keepalive: the bridge sends the text "ping" every 20 s; the DO auto-responds "pong" (setWebSocketAutoResponse).
import { z } from "zod";

export const Norm = z.number().min(0).max(1);
export const PointerMode = z.enum(["touch", "abs_mouse", "rel_mouse"]);
export const Mod = z.enum(["CTRL", "SHIFT", "ALT", "GUI"]);
export const NamedKey = z.enum(["ENTER", "TAB", "ESC", "BACKSPACE", "DELETE", "SPACE", "UP", "DOWN", "LEFT", "RIGHT", "HOME", "END", "PAGE_UP", "PAGE_DOWN"]);
export const KeyName = z.union([NamedKey, z.string().regex(/^[\x20-\x7E]$/)]);
export const ConsumerUsage = z.enum(["HOME", "BACK", "SEARCH", "VOL_UP", "VOL_DOWN", "MUTE", "PLAY_PAUSE", "NEXT", "PREV", "EJECT",
  /** fw ≥ UNLOCK_FW. The phone's power button: it locks a phone whose screen is on (and wakes one whose screen is off). */
  "POWER"]);
/** HID consumer usage ids the firmware sends for each ConsumerUsage. */
export const CONSUMER_USAGE_IDS: Record<z.infer<typeof ConsumerUsage>, number> = {
  HOME: 0x0223, BACK: 0x0224, SEARCH: 0x0221, VOL_UP: 0x00e9, VOL_DOWN: 0x00ea,
  MUTE: 0x00e2, PLAY_PAUSE: 0x00cd, NEXT: 0x00b5, PREV: 0x00b6, EJECT: 0x00b8, POWER: 0x0030,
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
   * Overrides the detected hardware (stored in NVS and applied at once; the screen re-initialises): screen I2C pins/address, or no screen;
   * an external WS2812 LED on a free pin. Omitted fields keep their stored value.
   */
  /* flip (fw ≥ TAPPET_NAME_FW 0.3.6): true draws the screen upside down (turned 180°), for a Keyboard mounted the other way
     up. From 0.3.6 a Keyboard that was never told otherwise draws flipped (the owner's boards sit that way). */
  z.object({ op: z.literal("set_hw"), screen: z.boolean().optional(), flip: z.boolean().optional(), sda: z.number().int().min(0).max(48).optional(),
    scl: z.number().int().min(0).max(48).optional(), i2cAddr: z.union([z.literal(0x3c), z.literal(0x3d)]).optional(),
    led: z.enum(["none", "ws2812"]).optional(), ledPin: z.number().int().min(0).max(48).optional() }),
  // ── fw ≥ UNLOCK_FW (0.3.5) only: the phone's unlock code, kept on the Clicker ("unattended", 2026-11-25) ──
  /**
   * Stores the unlock code (PIN / passcode) of one phone in the Clicker's own memory, so the Clicker can type it on that
   * phone's lock screen when nobody is there. text "" forgets it. The code is never stored on the server and never comes
   * back out: the Clicker reports only WHICH phones it holds a code for (BridgeHello.secrets) and sends a fresh hello
   * after every change. Hubs never record this command in a run or a log. select_phone's `keep` also forgets the codes
   * of phones that are no longer attached; setup `forget` erases all of them.
   */
  z.object({ op: z.literal("set_secret"), phoneId: z.string().min(1).max(40), text: z.string().max(64).regex(/^[\x20-\x7E]*$/) }),
  /**
   * Types the stored unlock code of `phoneId` (then ENTER when enter is true). Acked `bad_command` when the Clicker holds
   * no code for that phone, and like `type` otherwise (ble_disconnected, unsupported_in_mode …). Nothing about the text
   * is logged, echoed on the screen or put in an event.
   */
  z.object({ op: z.literal("type_secret"), phoneId: z.string().min(1).max(40), enter: z.boolean().default(true),
    charDelayMs: z.number().int().min(5).max(200).default(60) }),
]);
export const CmdEnvelope = z.object({ t: z.literal("cmd"), id: z.string().length(26), cmd: DeviceCommand });
export const AckError = z.enum(["busy", "bad_command", "ble_disconnected", "unsupported_in_mode", "paused", "timeout", "internal"]);
export const DeviceAck = z.object({ t: z.literal("ack"), id: z.string(), ok: z.boolean(), err: AckError.optional(), durMs: z.number().int().nonnegative() });
/** Hardware the Clicker detected at boot (or was told with set_hw). screen null = no screen found. */
export const ClickerHw = z.object({
  screen: z.object({ sda: z.number().int(), scl: z.number().int(), addr: z.number().int(), w: z.number().int(), h: z.number().int(),
    /** fw ≥ 0.3.6: the screen is drawn upside down (absent on older firmware = not flipped). */
    flip: z.boolean().optional() }).nullable(),
  led: z.enum(["none", "ws2812"]), ledPin: z.number().int().optional() });
export const BridgeHello = z.object({ t: z.literal("hello"), role: z.literal("bridge"), fw: z.string(), rigId: z.string(),
  mac: z.string(), mode: PointerMode, bleConnected: z.boolean(), freeHeap: z.number().int(),
  // fw ≥ 0.3.0 (all optional, so older hellos stay valid):
  /** Bluetooth name without the mode suffix: "Phonepilot Keyboard F429" (fw ≥ BLE_NAME_FW), "Tappet Keyboard F429" (0.3.6),
   *  "Clicker-F429" before. */
  name: z.string().max(32).optional(),
  hw: ClickerHw.optional(),
  /** Phone ids the Clicker holds a bond for (from setup `claim` or select_phone), any mode. */
  phones: z.array(z.string().max(40)).max(16).optional(),
  /** The phone select_phone picked (null = no filter). */
  activePhone: z.string().max(40).nullable().optional(),
  /** Phone id of the connected peer, when it is known. */
  peerPhone: z.string().max(40).nullable().optional(),
  /** fw ≥ UNLOCK_FW: the phone ids the Clicker holds an unlock code for (set_secret). Never the codes themselves. */
  secrets: z.array(z.string().max(40)).max(16).optional() });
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
/**
 * The Keyboard's Bluetooth name. From BLE_NAME_FW (0.3.7) on it is `Phonepilot Keyboard XXXX-<M>`: XXXX = the last four
 * hex digits of its address, M = the pointer mode's letter (T touch, A abs_mouse, R rel_mouse; each mode is its own
 * Bluetooth identity). That is the name a phone's Bluetooth list and pairing prompt show. It is too long for the
 * 31-byte advertisement next to the flags, appearance and HID service (18 bytes are left for the name, and
 * `Phonepilot Keyboard` is 19), so the firmware shortens it at its last space that fits and the advertisement carries
 * just `Phonepilot` (BLE_ADV_NAME); a scanner learns the full name once it connects.
 * Before: `Tappet Keyboard XXXX-<M>` (0.3.6, advertised as `Tappet Keyboard`), `Clicker-XXXX-<M>` (0.3.0–0.3.5) and
 * `PhoneBridge-XXXX-<M>` (older). Phones keep a bond by address, so a bond made under an old name keeps working; the
 * phone shows the new name after it next reads it, or after pairing again. Everything that recognises a Keyboard by
 * name accepts every generation (clickerIdFromName, isClickerBleName).
 */
export const BLE_NAME_FW = "0.3.7";
/** First firmware with the `Tappet Keyboard XXXX-<M>` name (0.3.6 only; BLE_NAME_FW from 0.3.7). */
export const TAPPET_NAME_FW = "0.3.6";
export const BLE_NAME_PREFIX = "Phonepilot Keyboard";
/** The shortened name a fw ≥ BLE_NAME_FW Keyboard advertises (BLE_NAME_PREFIX cut at its last space that fits). */
export const BLE_ADV_NAME = "Phonepilot";
/** Every shortened advertised name that carries no id, newest first (0.3.0–0.3.5 advertised the full `Clicker-…`). */
export const BLE_ADV_NAMES = [BLE_ADV_NAME, "Tappet Keyboard"] as const;
/** Every prefix a Keyboard's Bluetooth name has had, newest first. */
export const BLE_NAME_PREFIXES = ["Phonepilot Keyboard", "Tappet Keyboard", "Clicker", "PhoneBridge"] as const;
const BLE_NAME_RE = /^(?:Phonepilot Keyboard|Tappet Keyboard|Clicker|PhoneBridge)[ _-]([0-9A-Fa-f]{4})(?:-[A-Za-z])?$/;
/**
 * The four-digit id in a Keyboard's Bluetooth name or hello name ("Phonepilot Keyboard F429-A", "Phonepilot Keyboard
 * F429", "Tappet Keyboard F429-A", "Clicker-F429-T", "PhoneBridge-F429") → "F429" (upper case). Null for anything else,
 * including the shortened advertised names "Phonepilot" and "Tappet Keyboard", which carry no id.
 */
export function clickerIdFromName(name: string | null | undefined): string | null {
  const m = name ? BLE_NAME_RE.exec(name.trim()) : null;
  return m ? m[1]!.toUpperCase() : null;
}
/** True when `name` is a Keyboard's Bluetooth name of any generation, full or shortened. */
export function isClickerBleName(name: string | null | undefined): boolean {
  const n = name?.trim() ?? "";
  return (BLE_ADV_NAMES as readonly string[]).includes(n) || clickerIdFromName(n) !== null;
}
/** First firmware with set_secret / type_secret, BridgeHello.secrets and the POWER consumer key. */
export const UNLOCK_FW = "0.3.5";
/** At most this many unlock attempts (type_secret) per phone per UNLOCK_WINDOW_MS, whoever asks: a phone that keeps
 *  getting a wrong code locks itself out, and some erase themselves. A mechanical limit, like a coordinate bound. */
export const UNLOCK_MAX_ATTEMPTS = 3;
export const UNLOCK_WINDOW_MS = 15 * 60 * 1000;
/** What a Clicker running `fw` can do. Older firmware: Android ↔ iPhone switching (set_mode) and guided iPhone pairing. */
export const ClickerFeatures = z.object({
  /** select_phone: two phones of the same kind can share the Clicker. */
  selectPhone: z.boolean(),
  /** The `ui` command (screen / LEDs). */
  ui: z.boolean(),
  /** In-app iPhone attach with AccessorySetupKit (setup service advertised in every mode + setup claim). */
  iosAttach: z.boolean(),
  /** fw ≥ UNLOCK_FW: it can keep a phone's unlock code and type it (absent = false). */
  unlock: z.boolean().optional(),
});
export function clickerFeatures(fw: string | undefined | null): z.infer<typeof ClickerFeatures> {
  const ok = fwAtLeast(fw, CLICKER_FEATURES_FW);
  return { selectPhone: ok, ui: ok, iosAttach: ok, unlock: fwAtLeast(fw, UNLOCK_FW) };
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
