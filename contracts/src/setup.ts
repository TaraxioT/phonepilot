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
});
export const WifiNetwork = z.object({ ssid: Ssid, rssi: z.number().int().min(-127).max(0), secure: z.boolean() });
export const WifiNetworkList = z.object({ networks: z.array(WifiNetwork).max(SETUP_MAX_NETWORKS) });

// ── Phone app HTTP API ─────────────────────────────────────────────────────────────────────────────────────────────
// The app is setup only; tasks are given on the website. These three routes are all the setup wizard needs.
// Served under /app/* outside Cloudflare Access, authenticated with the phone's pairing credentials:
//   Authorization: Bearer <phoneToken>,  X-Rig-Id: <rigId>
// Errors use ApiError + HUB_ERROR_STATUS.
export const APP_ROUTES = {
  /** Issues a fresh bridge token for this rig (the old one stops working) so the app can hand it to the board. */
  bridgeToken: "POST /app/bridge-token",
  /** RigStatus for this rig, with `you` = the calling phone's id. */
  status: "GET /app/status",
  /** One tap through the board, for the setup wizard's "watch this" step. Responds with the DeviceAck. */
  testTap: "POST /app/test-tap",
  /**
   * Makes the calling phone the active phone of this rig's board (one board, several phones): the board restarts in
   * this phone's mode (touch for Android, mouse for iPhone) and shows up in its Bluetooth settings under that mode's
   * name. Responds with RigStatus (with `you`); 409 busy during a run. A no-op when this phone is already active.
   * "The board is connected to this phone" = phones[active].id == you && bridge.online && bridge.bleConnected &&
   * bridge.mode matches the platform (android touch, ios abs_mouse). Apps use that instead of scanning Bluetooth (iOS
   * hides HID devices from apps).
   */
  useBoard: "POST /app/use-board",
} as const;

export const AppBridgeTokenResponse = z.object({ bridgeToken: z.string().min(1).max(128) });
export const AppTestTapRequest = z.object({ x: Norm, y: Norm });

export type SetupCommand = z.infer<typeof SetupCommand>;
export type SetupStatus = z.infer<typeof SetupStatus>;
export type WifiNetwork = z.infer<typeof WifiNetwork>;
export type WifiNetworkList = z.infer<typeof WifiNetworkList>;
export type AppBridgeTokenResponse = z.infer<typeof AppBridgeTokenResponse>;
export type AppTestTapRequest = z.infer<typeof AppTestTapRequest>;
