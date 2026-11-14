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
export const SetupCommand = z.discriminatedUnion("op", [
  /** Starts a Wi-Fi scan; the result arrives as a `networks` notification. */
  z.object({ op: z.literal("scan_wifi") }),
  /** Saves the network and joins it; progress arrives as `status` notifications. Empty password = open network. */
  z.object({ op: z.literal("set_wifi"), ssid: Ssid, password: z.string().max(63).default("") }),
  /** Saves the server settings and connects the bridge socket. */
  z.object({ op: z.literal("set_server"), origin: z.string().url().startsWith("https://").max(120),
    rigId: z.string().min(1).max(64), bridgeToken: z.string().min(1).max(128) }),
  z.object({ op: z.literal("reboot") }),
  /** Erases Wi-Fi and server settings (same as holding BOOT). Bonds are kept. */
  z.object({ op: z.literal("forget") }),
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
  /** fw ≥ 0.3.0: the phone id this link is claimed as, when known. */
  phoneId: z.string().max(40).optional(),
});
export const WifiNetwork = z.object({ ssid: Ssid, rssi: z.number().int().min(-127).max(0), secure: z.boolean() });
export const WifiNetworkList = z.object({ networks: z.array(WifiNetwork).max(SETUP_MAX_NETWORKS) });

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
export const SetupStepRecord = z.object({ state: SetupStepState, detail: z.string().max(200).optional(), at: z.number().int() });
/** The latest report per step (steps never reported are absent). */
export const SetupProgress = z.partialRecord(SetupStep, SetupStepRecord);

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
export type AppNewClickerResponse = z.infer<typeof AppNewClickerResponse>;
