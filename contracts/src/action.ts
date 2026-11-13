// The shared verb set for agent tools AND recipe steps (normalized coords).
import { z } from "zod";
import { KeyName, Mod, Norm } from "./device.js";

export const SystemAction = z.enum(["home", "back", "app_switcher", "search", "keyboard_toggle", "volume_up", "volume_down"]);
export const Action = z.discriminatedUnion("op", [
  z.object({ op: z.literal("tap"), x: Norm, y: Norm }),
  z.object({ op: z.literal("tap_text"), text: z.string().min(1), occurrence: z.number().int().min(1).default(1), approve: z.boolean().default(false) }),
  z.object({ op: z.literal("long_press"), x: Norm, y: Norm, holdMs: z.number().int().min(300).max(5000).default(800) }),
  z.object({ op: z.literal("swipe"), x1: Norm, y1: Norm, x2: Norm, y2: Norm, durationMs: z.number().int().min(50).max(3000).default(300) }),
  // May contain {{param}}. performAction splits rendered ASCII text into DeviceCommand "type" chunks of <= TYPE_CHUNK_MAX chars.
  z.object({ op: z.literal("type"), text: z.string().min(1).max(4000) }),
  z.object({ op: z.literal("key"), key: KeyName, mods: z.array(Mod).max(4).default([]) }),
  z.object({ op: z.literal("system"), action: SystemAction }),
  z.object({ op: z.literal("run_shortcut"), name: z.string().min(1) }), // ios only
  z.object({ op: z.literal("open_app"), name: z.string().min(1) }),
  z.object({ op: z.literal("expect"), text: z.string().min(1), timeoutMs: z.number().int().min(0).max(60000).default(8000), absent: z.boolean().default(false) }),
  z.object({ op: z.literal("wait"), ms: z.number().int().min(0).max(30000) }),
  // Saves the current screen to the phone's gallery (HubClient.saveScreenshot); Android only for now.
  z.object({ op: z.literal("screenshot") }),
]);
export const ActionError = z.enum(["text_not_found", "expect_timeout", "bridge_error", "phone_offline", "bridge_offline", "landscape_unsupported",
  "unsupported_on_platform", "non_ascii_text", "paused", "approval_required", "approval_denied"]);

/** Max characters in one DeviceCommand "type"; longer Action "type" text is sent as consecutive chunks. */
export const TYPE_CHUNK_MAX = 512;

/** Approval keywords (case-insensitive, whole word). */
export const APPROVAL_KEYWORDS = ["send", "pay", "buy", "purchase", "order", "checkout", "confirm", "delete", "remove", "transfer",
  "post", "publish", "submit", "call", "subscribe", "accept", "allow"] as const;
/** OCR box contains the tap point, or its center is within this normalized distance. */
export const APPROVAL_PROXIMITY = 0.08;
/** Pending approvals expire (= denied) after this long. */
export const APPROVAL_TTL_MS = 10 * 60 * 1000;

export type SystemAction = z.infer<typeof SystemAction>;
export type Action = z.infer<typeof Action>;
export type ActionInput = z.input<typeof Action>;
export type ActionError = z.infer<typeof ActionError>;
