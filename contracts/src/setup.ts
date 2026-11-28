// Board setup over Bluetooth (phone app ⇄ firmware) and the phone app's HTTP API (phone app ⇄ Worker).
// Contract change 2026-11-14 (Lead): the PhoneBridge app sets up the board itself; no captive portal, no copied tokens.
import { z } from "zod";
import { Norm, PointerMode } from "./device.js";

// ── Bluetooth setup service ────────────────────────────────────────────────────────────────────────────────────────
// A GATT service on the same NimBLE peripheral as the HID service. Every characteristic requires an encrypted
// (bonded) link, so only the phone that paired with the board can read or change its settings. Bonding is the same
// system pairing dialog the HID side needs, so the user sees one prompt.
// Values are UTF-8 JSON, at most SETUP_MAX_VALUE_BYTES. Apps should request MTU 517 before reading or writing.

export const SETUP_SERVICE_UUID = "7b1e0001-5a3c-4c8e-9f2a-3d6b8e1c4f00";
export const SETUP_CHAR_UUIDS = {
  /** read + notify: SetupStatus. Notifies on every Wi-Fi or server state change. */
  status: "7b1e0002-5a3c-4c8e-9f2a-3d6b8e1c4f00",
  /** read + notify: WifiNetworkList, refreshed after each scan_wifi. */
  networks: "7b1e0003-5a3c-4c8e-9f2a-3d6b8e1c4f00",
  /** write (with response): SetupCommand. The write fails with an ATT error if the JSON doesn't parse. */
  control: "7b1e0004-5a3c-4c8e-9f2a-3d6b8e1c4f00",
} as const;
export const SETUP_MAX_VALUE_BYTES = 512;
/** Strongest networks first, de-duplicated by SSID, hidden SSIDs dropped. */
export const SETUP_MAX_NETWORKS = 7;

const Ssid = z.string().min(1).max(32);
/** Starts a Wi-Fi scan; the result arrives as a `networks` notification. */
const ScanWifiCmd = z.object({ op: z.literal("scan_wifi") });
/** Saves the network and joins it; progress arrives as `status` notifications. Empty password = open network. */
const SetWifiCmd = z.object({ op: z.literal("set_wifi"), ssid: Ssid, password: z.string().max(63).default("") });
/** Saves the server settings and connects the bridge socket. */
const SetServerCmd = z.object({ op: z.literal("set_server"), origin: z.string().url().startsWith("https://").max(120),
  rigId: z.string().min(1).max(64), bridgeToken: z.string().min(1).max(128) });
const RebootCmd = z.object({ op: z.literal("reboot") });
/** Erases Wi-Fi and server settings (same as holding BOOT). Bonds are kept. */
const ForgetCmd = z.object({ op: z.literal("forget") });
export const SetupCommand = z.discriminatedUnion("op", [
  ScanWifiCmd, SetWifiCmd, SetServerCmd, RebootCmd, ForgetCmd,
  /**
   * fw ≥ 0.3.0: tells the Clicker which phone this bonded link is (phones.id). The Clicker records the peer's identity
   * address under this phone id (for select_phone) and sends BridgeEvent phone_claimed. Older firmware rejects it with
   * ATT 0x13; apps ignore that.
   */
  z.object({ op: z.literal("claim"), phoneId: z.string().min(1).max(40) }),
]);

export const SetupWifiState = z.enum(["unset", "connecting", "connected", "failed"]);
export const SetupServerState = z.enum(["unset", "connecting", "online", "auth_failed", "unreachable"]);
export const SetupStatus = z.object({
  fw: z.string(),
  mode: PointerMode,
  wifi: SetupWifiState,
  ssid: z.string().max(32).optional(),
  ip: z.string().max(45).optional(),
  rssi: z.number().int().min(-127).max(0).optional(),
  server: SetupServerState,
  rigId: z.string().max(64).optional(),
  /** Short machine-readable reason when wifi or server failed, e.g. "wrong_password", "no_ap", "dns", "tls". */
  err: z.string().max(64).optional(),
  bleConnected: z.boolean(),
  /** fw ≥ 0.3.0: the phone id of the current HID peer, when known (the same value on every setup link). */
  phoneId: z.string().max(40).optional(),
});
export const WifiNetwork = z.object({ ssid: Ssid, rssi: z.number().int().min(-127).max(0), secure: z.boolean() });
export const WifiNetworkList = z.object({ networks: z.array(WifiNetwork).max(SETUP_MAX_NETWORKS) });

// ── Setup over USB (computer ⇄ firmware, fw ≥ 0.3.4) ───────────────────────────────────────────────────────────────
// Contract change 2026-11-25 "either side": the website sets up a Clicker that is plugged into the computer, with the
// same commands the phone app sends over Bluetooth, so setup can start and finish on either one. Transport: the
// Clicker's USB serial port (Web Serial in the browser), SERIAL_SETUP_BAUD, 8N1, one message per line ("\n"; the Clicker
// also accepts "\r\n"). The port carries the firmware's log lines too: a host reads only lines that start with one of
// the SERIAL_SETUP_PREFIX words and ignores every other line.
//   computer → Clicker   setup <SerialSetupCommand JSON>
//   Clicker → computer   setup-ok <op>                           the command was accepted (it runs like its Bluetooth twin)
//                        setup-err <SerialSetupError>            the line was refused; nothing changed
//                        setup-status <SerialSetupStatus JSON>   answer to `status`, and again after every change of
//                                                                Wi-Fi, server, Bluetooth or pairing state
//                        setup-networks <WifiNetworkList JSON>   once per scan_wifi, when the scan ends
// The Clicker never prints a Wi-Fi password or a bridge token. Holding the cable is the authorisation (as it is for
// flashing); no phone needs to be bonded first. `claim` is Bluetooth only (it names the Bluetooth peer).
// Plugging the Clicker in starts it, so its first status often says wifi "connecting" (joining the network it already
// has) or server "connecting": a host waits for that to settle before it asks for Wi-Fi or issues a new key.
// A Clicker older than SERIAL_SETUP_FW answers nothing: a host that gets no `setup-status` within a few seconds of
// `status` says "Update the Clicker" and points to the phone.
export const SERIAL_SETUP_FW = "0.3.4";
export const SERIAL_SETUP_BAUD = 115200;
export const SERIAL_SETUP_PREFIX = { command: "setup ", ok: "setup-ok ", err: "setup-err ", status: "setup-status ",
  networks: "setup-networks " } as const;
export const SerialSetupCommand = z.discriminatedUnion("op", [
  ScanWifiCmd, SetWifiCmd, SetServerCmd, RebootCmd, ForgetCmd,
  /** Asks for a `setup-status` line now. */
  z.object({ op: z.literal("status") }),
  /** Turns pairing mode on for 120 s (the same as one press of the Clicker's button; no change when it is already on). */
  z.object({ op: z.literal("pair") }),
]);
/** bad_json = the text after "setup " isn't JSON · invalid = JSON that isn't a SerialSetupCommand · busy = queue full. */
export const SerialSetupError = z.enum(["bad_json", "invalid", "busy"]);
/** SetupStatus plus what a computer can't learn another way: name = "Clicker-F429" (the hello's name); pairing = pairing mode is on. */
export const SerialSetupStatus = SetupStatus.extend({ name: z.string().max(32).optional(), pairing: z.boolean().optional() });

/** The line a host writes for a command (without the newline). */
export function serialSetupLine(cmd: z.input<typeof SerialSetupCommand>): string {
  return SERIAL_SETUP_PREFIX.command + JSON.stringify(SerialSetupCommand.parse(cmd));
}
export type SerialSetupMessage =
  | { t: "ok"; op: string }
  | { t: "err"; code: z.infer<typeof SerialSetupError> }
  | { t: "status"; status: z.infer<typeof SerialSetupStatus> }
  | { t: "networks"; networks: z.infer<typeof WifiNetworkList>["networks"] };
/** One line from the Clicker. Null for a log line, and for a setup line that doesn't parse (hosts skip both). */
export function parseSerialSetupLine(line: string): SerialSetupMessage | null {
  const l = line.trim();
  const json = (prefix: string): unknown => {
    try { return JSON.parse(l.slice(prefix.length)); } catch { return undefined; }
  };
  if (l.startsWith(SERIAL_SETUP_PREFIX.ok)) {
    const op = l.slice(SERIAL_SETUP_PREFIX.ok.length).trim();
    return op ? { t: "ok", op } : null;
  }
  if (l.startsWith(SERIAL_SETUP_PREFIX.err)) {
    const code = SerialSetupError.safeParse(l.slice(SERIAL_SETUP_PREFIX.err.length).trim());
    return code.success ? { t: "err", code: code.data } : null;
  }
  if (l.startsWith(SERIAL_SETUP_PREFIX.status)) {
    const st = SerialSetupStatus.safeParse(json(SERIAL_SETUP_PREFIX.status));
    return st.success ? { t: "status", status: st.data } : null;
  }
  if (l.startsWith(SERIAL_SETUP_PREFIX.networks)) {
    const n = WifiNetworkList.safeParse(json(SERIAL_SETUP_PREFIX.networks));
    return n.success ? { t: "networks", networks: n.data.networks } : null;
  }
  return null;
}

// ── Phone app HTTP API ─────────────────────────────────────────────────────────────────────────────────────────────
// Phones first (contract change 2026-11-14 "phones-first"): a phone's token identifies the PHONE. Every /app/* route
// and /ws/phone authenticate with `Authorization: Bearer <phoneToken>` only; the server resolves phone → its current hub
// (its Clicker, or a hub of its own when it has none). X-Rig-Id / ?rig= from older apps are ignored. Attaching, moving
// or detaching is a server-side change: the app never re-pairs. When the phone moves to another hub its socket is
// closed with HUB_CLOSE.moved (4005) and the app reconnects at once with the same token.
// Served outside Cloudflare Access. Errors use ApiError + HUB_ERROR_STATUS.
export const APP_ROUTES = {
  /** RigStatus of the phone's hub, with `you` = the calling phone's id. Works with no Clicker (clicker: null). */
  status: "GET /app/status",
  /** Reports one onboarding step (SetupProgressRequest) → 204. Stored on the phone and pushed live to the computer. */
  setupProgress: "POST /app/setup-progress",
  /**
   * Attaches an existing Clicker of this account (AttachClickerRequest) to the calling phone and makes this phone the
   * one it serves (attach state "pending" until Bluetooth is connected). Responds with RigStatus. not_found for an
   * unknown Clicker; busy (409) while a run holds that Clicker.
   */
  attach: "POST /app/attach",
  /**
   * A brand-new Clicker (no server settings yet): creates it, attaches it to the calling phone, and returns its server
   * credentials (AppNewClickerResponse) for setup `set_server`. Shown once.
   * "Either side" (2026-11-25): when the phone's current Clicker is one that was created for setup and never came
   * online (no hello yet) and no other phone is attached to it, that Clicker is reused (same clickerId, a fresh bridge
   * token) instead of creating another. So a setup begun on the computer and finished on the phone (or begun twice)
   * leaves one Clicker, not two.
   */
  newClicker: "POST /app/clickers",
  /** Issues a fresh bridge token for the calling phone's attached Clicker (the old one stops working) → AppBridgeTokenResponse. */
  bridgeToken: "POST /app/bridge-token",
  /**
   * "Use it here": the calling phone's attached Clicker serves this phone now (set_mode across kinds; select_phone
   * within a kind on fw ≥ 0.3.0, else 409 with "Update the Clicker…"). Responds with RigStatus; busy during a run;
   * needs_clicker when the phone has no Clicker.
   */
  useClicker: "POST /app/use-clicker",
  /** Legacy alias of useClicker (apps before phones-first). */
  useBoard: "POST /app/use-board",
  /** Detaches the calling phone's Clicker (server side only; the Clicker keeps its bond) → RigStatus of its own hub. */
  detach: "POST /app/detach",
  /** One tap through the Clicker (setup "test_tap" step) → DeviceAck. needs_clicker without one serving this phone. */
  testTap: "POST /app/test-tap",
  /**
   * What the AI is doing on the calling phone now (AppActivity): its newest task while it runs, or for 10 minutes after
   * it ended; run null otherwise. Apps poll it every ~2 s while their home screen is visible.
   */
  activity: "GET /app/activity",
  /**
   * "Unattended" (2026-11-25), iPhone: tells the server where screen sharing stands on this iPhone (SharePromptRequest)
   * → 204. shown = the app has just brought up iOS's own sheet with the Start Broadcast button (it does that by itself
   * whenever it comes to the front while sharing is off, unless the person turned that off); a bring-up waits for this
   * before the Clicker presses the button. stopped = sharing ended while the app was in front.
   */
  sharePrompt: "POST /app/share-prompt",
} as const;

/**
 * The website's twins of the phone app's setup routes (behind Cloudflare Access, like every /api/* route), so a Clicker
 * plugged into the computer can be set up there ("either side", 2026-11-25). Same behaviour, same errors; the phone
 * is named in the path instead of by its token.
 */
export const WEB_SETUP_ROUTES = {
  /** As APP_ROUTES.newClicker, for :phoneId → AppNewClickerResponse (201), including the reuse rule. */
  newClicker: "POST /api/phones/:phoneId/clickers",
  /** As APP_ROUTES.bridgeToken, for :phoneId's attached Clicker → AppBridgeTokenResponse. needs_clicker without one. */
  bridgeToken: "POST /api/phones/:phoneId/bridge-token",
  /** Reports a step the computer did (WebSetupProgressRequest) → 204. Stored and pushed like the phone's own reports. */
  setupProgress: "POST /api/phones/:phoneId/setup-progress",
} as const;

/** Close codes a hub sends to phone, bridge and UI sockets (also listed in cloud/src/hub/DeviceHub.ts). */
export const HUB_CLOSE = {
  replaced: 4000, tokenRotated: 4001, noReply: 4002, idle: 4003, removed: 4004,
  /** The phone moved to another hub (attached, detached, or its Clicker changed): reconnect with the same token. */
  moved: 4005,
} as const;

// ── Setup progress (phone → server → computer) ─────────────────────────────────────────────────────────────────────
export const SetupStep = z.enum(["linked", "screen", "permissions", "clicker_found", "clicker_connected", "clicker_wifi",
  "clicker_online", "test_tap", "ready"]);
export const SetupStepState = z.enum(["active", "done", "failed", "skipped"]);
export const SetupProgressRequest = z.object({ step: SetupStep, state: SetupStepState, detail: z.string().max(200).optional() });
/**
 * The steps a computer can do over USB. The Bluetooth steps (clicker_found, clicker_connected), the test tap and ready
 * are the phone's alone: the system pairing prompt only exists there.
 */
export const WebSetupProgressRequest = z.object({ step: z.enum(["clicker_wifi", "clicker_online"]), state: SetupStepState,
  detail: z.string().max(200).optional() });
export const SetupStepRecord = z.object({ state: SetupStepState, detail: z.string().max(200).optional(), at: z.number().int() });
/** The latest report per step (steps never reported are absent). */
export const SetupProgress = z.partialRecord(SetupStep, SetupStepRecord);

export const SharePromptRequest = z.object({ state: z.enum(["shown", "stopped"]) });
export const AttachClickerRequest = z.object({ clickerId: z.string().min(1).max(64) });
export const AppNewClickerResponse = z.object({ clickerId: z.string(), bridgeToken: z.string().min(1).max(128),
  /** The Worker origin for set_server. */
  origin: z.string().url() });
export const AppBridgeTokenResponse = z.object({ bridgeToken: z.string().min(1).max(128) });
export const AppTestTapRequest = z.object({ x: Norm, y: Norm });
/** step = actions done so far; last = the AI's latest words, else the latest action (plain words, ≤ 200 chars). */
export const AppActivity = z.object({ run: z.object({ id: z.string(), prompt: z.string().nullable(),
  status: z.enum(["queued", "running", "waiting_approval", "succeeded", "failed", "cancelled"]),
  step: z.number().int().min(0), last: z.string().max(200).nullable(), startedAt: z.number().int(), endedAt: z.number().int().nullable() }).nullable() });

export type SetupCommand = z.infer<typeof SetupCommand>;
export type SerialSetupCommand = z.infer<typeof SerialSetupCommand>;
export type SerialSetupError = z.infer<typeof SerialSetupError>;
export type SerialSetupStatus = z.infer<typeof SerialSetupStatus>;
export type WebSetupProgressRequest = z.infer<typeof WebSetupProgressRequest>;
export type SetupStatus = z.infer<typeof SetupStatus>;
export type WifiNetwork = z.infer<typeof WifiNetwork>;
export type WifiNetworkList = z.infer<typeof WifiNetworkList>;
export type AppBridgeTokenResponse = z.infer<typeof AppBridgeTokenResponse>;
export type AppTestTapRequest = z.infer<typeof AppTestTapRequest>;
export type AppActivity = z.infer<typeof AppActivity>;
export type SetupStep = z.infer<typeof SetupStep>;
export type SetupStepState = z.infer<typeof SetupStepState>;
export type SetupProgressRequest = z.infer<typeof SetupProgressRequest>;
export type SetupStepRecord = z.infer<typeof SetupStepRecord>;
export type SetupProgress = z.infer<typeof SetupProgress>;
export type AttachClickerRequest = z.infer<typeof AttachClickerRequest>;
export type SharePromptRequest = z.infer<typeof SharePromptRequest>;
export type AppNewClickerResponse = z.infer<typeof AppNewClickerResponse>;
