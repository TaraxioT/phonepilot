import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { ZodType } from "zod";
import * as C from "../src/index.js";

const FIXTURES = join(import.meta.dirname, "..", "fixtures");
const schemas = C as unknown as Record<string, ZodType>;

function fixtures(dir: string) {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => ({ file: f, schema: f.split(".")[0]!, data: JSON.parse(readFileSync(join(dir, f), "utf8")) }));
}

describe("fixtures", () => {
  const valid = fixtures(FIXTURES);
  const invalid = fixtures(join(FIXTURES, "invalid"));

  test("there is a valid fixture for every wire message", () => {
    const names = new Set(valid.map((v) => v.schema));
    for (const s of ["CmdEnvelope", "DeviceAck", "BridgeHello", "BridgeEvent", "PhoneHello", "FrameRequest", "FrameResponse",
      "FrameError", "ClipboardSet", "PhoneAck", "Action", "Recipe", "RecipeDraft", "RunEvent", "StoredRunEvent", "RigStatus",
      "CommandInput", "StartAgentRun", "RunnerToWorker", "WorkerToRunner", "RunnerStatus"]) {
      expect(names, s).toContain(s);
    }
  });

  test.each(valid.map((v) => [v.file, v] as const))("every fixture parses with its schema: %s", (_f, v) => {
    const schema = schemas[v.schema];
    expect(schema, `no export named ${v.schema}`).toBeDefined();
    const r = schema!.safeParse(v.data);
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
  });

  test.each(invalid.map((v) => [v.file, v] as const))("every invalid fixture is rejected: %s", (_f, v) => {
    const schema = schemas[v.schema];
    expect(schema, `no export named ${v.schema}`).toBeDefined();
    expect(schema!.safeParse(v.data).success).toBe(false);
  });
});

test("type rejects non-ASCII", () => expect(C.DeviceCommand.safeParse({ op: "type", text: "héllo" }).success).toBe(false));
test("tap defaults holdMs to 60", () => expect(C.DeviceCommand.parse({ op: "tap", x: 0.5, y: 0.5 })).toMatchObject({ holdMs: 60 }));
test("coordinates outside [0,1] rejected", () => expect(C.Action.safeParse({ op: "tap", x: 1.2, y: 0 }).success).toBe(false));
test("recipe needs at least one step", () =>
  expect(C.RecipeDraft.safeParse({ name: "x", platform: "ios", steps: [] }).success).toBe(false));
test("recipe params default secret to false and accept secret: true", () => {
  const d = C.RecipeDraft.parse({ name: "x", platform: "ios", params: { a: {}, pin: { secret: true } }, steps: [{ op: "system", action: "home" }] });
  expect(d.params).toEqual({ a: { secret: false }, pin: { secret: true } });
  expect(C.RecipeDraft.safeParse({ name: "x", platform: "ios", params: { pin: { secret: "yes" } }, steps: [{ op: "system", action: "home" }] }).success).toBe(false);
});
test("cmd envelope id must be a 26-char ULID-length string", () =>
  expect(C.CmdEnvelope.safeParse({ t: "cmd", id: "short", cmd: { op: "status" } }).success).toBe(false));
test("SYSTEM_KEYS entries are valid device commands", () => {
  for (const platform of ["ios", "android"] as const) {
    for (const cmds of Object.values(C.SYSTEM_KEYS[platform])) {
      for (const cmd of cmds ?? []) expect(C.DeviceCommand.safeParse(cmd).success).toBe(true);
    }
  }
});
test("android app_switcher is GUI+TAB (spike S5: ALT+TAB only switches to the previous app)", () =>
  expect(C.SYSTEM_KEYS.android.app_switcher).toEqual([{ op: "key", key: "TAB", mods: ["GUI"] }]));
test("android has no keyboard_toggle and ios has no back", () => {
  expect(C.SYSTEM_KEYS.ios.back).toBeUndefined();
  expect(C.SYSTEM_KEYS.android.keyboard_toggle).toBeUndefined();
});

describe("review fixes", () => {
  test("Action carries the same bounds as DeviceCommand", () => {
    expect(C.Action.safeParse({ op: "long_press", x: 0.5, y: 0.5, holdMs: 10000 }).success).toBe(false);
    expect(C.Action.safeParse({ op: "swipe", x1: 0, y1: 0, x2: 1, y2: 1, durationMs: 99999 }).success).toBe(false);
    expect(C.Action.safeParse({ op: "key", key: "a", mods: ["CTRL", "SHIFT", "ALT", "GUI", "CTRL"] }).success).toBe(false);
    expect(C.Action.safeParse({ op: "expect", text: "x", timeoutMs: -5 }).success).toBe(false);
    expect(C.TYPE_CHUNK_MAX).toBe(512);
  });

  test("HubError code survives a trip through a plain Error (Workers RPC keeps only name/message)", () => {
    const e = new C.HubError("phone_offline", "no phone socket");
    expect(C.hubErrorCode(e)).toBe("phone_offline");
    const overRpc = new Error(e.message);
    expect(C.hubErrorCode(overRpc)).toBe("phone_offline");
    expect(C.hubErrorCode(new Error("boom"))).toBeNull();
    expect(C.hubErrorCode("paused")).toBeNull();
  });

  test("every hub error code has an HTTP status, and ApiError parses the body", () => {
    for (const code of C.HubErrorCode.options) expect(C.HUB_ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
    expect(C.ApiError.parse({ error: "paused" })).toEqual({ error: "paused" });
  });

  test("HTTP shapes exist for every route the lanes share", () => {
    for (const s of ["Rig", "RigListResponse", "CreateRigRequest", "CreateRigResponse", "Run", "StartRunRequest", "StartRunResponse",
      "RunDetail", "Approval", "ApprovalDecision", "CreateApprovalRequest", "CreateApprovalResponse", "ApprovalStatusResponse",
      "FrameMeta", "InternalFrameResponse", "SnapshotResponse", "ClipboardRequest", "RecipeSummary", "RecipeVersion", "RecipeDetail",
      "SaveRecipeRequest", "SaveRecipeResponse", "RunRecipeRequest", "ScheduleRequest", "WebhookTokenResponse", "HookRunRequest"]) {
      expect(schemas[s], s).toBeDefined();
    }
  });
});

describe("contract change 2026-11-12 (lane W)", () => {
  test("list and action response shapes exist", () => {
    for (const s of ["RunListResponse", "ApprovalListResponse", "RecipeListResponse", "UiMessage"]) expect(schemas[s], s).toBeDefined();
  });

  test("UI socket messages carry a t discriminator", () => {
    const status = JSON.parse(readFileSync(join(FIXTURES, "RigStatus.online.json"), "utf8"));
    const event = JSON.parse(readFileSync(join(FIXTURES, "StoredRunEvent.default.json"), "utf8"));
    expect(C.UiMessage.parse({ t: "status", status }).t).toBe("status");
    expect(C.UiMessage.parse({ t: "event", event }).t).toBe("event");
    expect(C.UiMessage.safeParse(status).success).toBe(false); // bare payloads are not valid UI messages
  });
});

// "Either side" (2026-11-25): setup over USB.
test("serialSetupLine writes one setup line and fills defaults", () => {
  expect(C.serialSetupLine({ op: "status" })).toBe('setup {"op":"status"}');
  expect(C.serialSetupLine({ op: "set_wifi", ssid: "Cafe" })).toBe('setup {"op":"set_wifi","ssid":"Cafe","password":""}');
  expect(() => C.serialSetupLine({ op: "claim", phoneId: "ph_1" } as never)).toThrow();
});
test("parseSerialSetupLine reads the Clicker's setup lines and skips everything else", () => {
  expect(C.parseSerialSetupLine("setup-ok set_wifi\r")).toEqual({ t: "ok", op: "set_wifi" });
  expect(C.parseSerialSetupLine("setup-err bad_json")).toEqual({ t: "err", code: "bad_json" });
  expect(C.parseSerialSetupLine("setup-err nonsense")).toBeNull();
  expect(C.parseSerialSetupLine('setup-status {"fw":"0.3.4","mode":"touch","wifi":"unset","server":"unset","bleConnected":false,"name":"Clicker-F429","pairing":true}'))
    .toEqual({ t: "status", status: { fw: "0.3.4", mode: "touch", wifi: "unset", server: "unset", bleConnected: false, name: "Clicker-F429", pairing: true } });
  expect(C.parseSerialSetupLine('setup-networks {"networks":[{"ssid":"Home","rssi":-40,"secure":true}]}'))
    .toEqual({ t: "networks", networks: [{ ssid: "Home", rssi: -40, secure: true }] });
  expect(C.parseSerialSetupLine("setup-status {not json")).toBeNull();
  expect(C.parseSerialSetupLine("[  1234][I][WsClient.cpp:88] connected")).toBeNull();
  expect(C.parseSerialSetupLine("")).toBeNull();
});

// The Keyboard's Bluetooth name (fw 0.3.7; "Tappet Keyboard" on 0.3.6).
test("clickerIdFromName reads the id from every generation of the Bluetooth name", () => {
  expect(C.clickerIdFromName("Phonepilot Keyboard F429-A")).toBe("F429");
  expect(C.clickerIdFromName("Phonepilot Keyboard f429")).toBe("F429");
  expect(C.clickerIdFromName("Tappet Keyboard F429-A")).toBe("F429");
  expect(C.clickerIdFromName("Tappet Keyboard f429")).toBe("F429");
  expect(C.clickerIdFromName("Clicker-3B9D-T")).toBe("3B9D");
  expect(C.clickerIdFromName("Clicker-3B9D")).toBe("3B9D");
  expect(C.clickerIdFromName("PhoneBridge-00AF-R")).toBe("00AF");
  for (const no of ["Phonepilot", "Phonepilot Keyboard", "Phonepilot Keyboard F4", "Phonepilot Keyboard F429-AB", "Tappet Keyboard",
    "Office F429", "Clicker", "", null, undefined]) {
    expect(C.clickerIdFromName(no), String(no)).toBeNull();
  }
  expect(C.isClickerBleName("Phonepilot")).toBe(true); // what a 0.3.7+ Keyboard advertises
  expect(C.isClickerBleName(" Phonepilot ")).toBe(true);
  expect(C.isClickerBleName("Tappet Keyboard")).toBe(true); // what a 0.3.6 Keyboard advertises
  expect(C.isClickerBleName("Phonepilot Keyboard F429-A")).toBe(true);
  expect(C.isClickerBleName("Tappet Keyboard F429-A")).toBe(true);
  expect(C.isClickerBleName("Clicker-F429-T")).toBe(true);
  expect(C.isClickerBleName("Magic Keyboard")).toBe(false);
  expect(C.isClickerBleName("Phonepilot Keyboard")).toBe(false); // nothing advertises the prefix alone
  expect(C.isClickerBleName("Phonepilot Pro")).toBe(false);
});

test("the Bluetooth name's constants", () => {
  expect(C.BLE_NAME_FW).toBe("0.3.7");
  expect(C.TAPPET_NAME_FW).toBe("0.3.6");
  expect(C.BLE_NAME_PREFIX).toBe("Phonepilot Keyboard");
  expect(C.BLE_ADV_NAME).toBe("Phonepilot");
  expect([...C.BLE_ADV_NAMES]).toEqual(["Phonepilot", "Tappet Keyboard"]);
  expect([...C.BLE_NAME_PREFIXES]).toEqual(["Phonepilot Keyboard", "Tappet Keyboard", "Clicker", "PhoneBridge"]);
  // The advertisement has 18 bytes for the name; the firmware cuts the full name at its last space that fits.
  const full = `${C.BLE_NAME_PREFIX} F429-A`;
  expect(full.slice(0, full.lastIndexOf(" ", 18))).toBe(C.BLE_ADV_NAME);
});
