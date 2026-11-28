import { describe, expect, test } from "vitest";
import * as C from "../src/index.js";

describe("board setup over Bluetooth (contract change 2026-11-14, Lead)", () => {
  test("service and characteristic UUIDs are distinct 128-bit UUIDs", () => {
    const ids = [C.SETUP_SERVICE_UUID, ...Object.values(C.SETUP_CHAR_UUIDS)];
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("setup commands: scan, Wi-Fi, server, reboot, forget", () => {
    expect(C.SetupCommand.parse({ op: "scan_wifi" })).toEqual({ op: "scan_wifi" });
    expect(C.SetupCommand.parse({ op: "set_wifi", ssid: "Home", password: "pw12345678" }).op).toBe("set_wifi");
    expect(C.SetupCommand.parse({ op: "set_wifi", ssid: "Open" })).toEqual({ op: "set_wifi", ssid: "Open", password: "" });
    expect(C.SetupCommand.safeParse({ op: "set_wifi", ssid: "" }).success).toBe(false);
    expect(C.SetupCommand.safeParse({ op: "set_wifi", ssid: "x".repeat(33) }).success).toBe(false);
    expect(C.SetupCommand.safeParse({ op: "set_wifi", ssid: "Home", password: "x".repeat(64) }).success).toBe(false);
    const srv = { op: "set_server", origin: "https://phonepilot.example.dev", rigId: "rig_1", bridgeToken: "t".repeat(43) };
    expect(C.SetupCommand.parse(srv)).toEqual(srv);
    expect(C.SetupCommand.safeParse({ ...srv, origin: "http://plain.example" }).success).toBe(false);
    expect(C.SetupCommand.parse({ op: "reboot" }).op).toBe("reboot");
    expect(C.SetupCommand.parse({ op: "forget" }).op).toBe("forget");
  });

  test("every setup command fits one 512-byte characteristic write", () => {
    const worst = { op: "set_server", origin: `https://${"o".repeat(112)}`, rigId: "r".repeat(64), bridgeToken: "t".repeat(128) };
    expect(C.SetupCommand.safeParse(worst).success).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(worst)).length).toBeLessThanOrEqual(C.SETUP_MAX_VALUE_BYTES);
    const wifi = { op: "set_wifi", ssid: "s".repeat(32), password: "p".repeat(63) };
    expect(new TextEncoder().encode(JSON.stringify(wifi)).length).toBeLessThanOrEqual(C.SETUP_MAX_VALUE_BYTES);
  });

  test("setup status reports Wi-Fi and server state", () => {
    const s = C.SetupStatus.parse({ fw: "0.2.0", mode: "touch", wifi: "connected", ssid: "Home", ip: "192.168.0.40", rssi: -55,
      server: "online", rigId: "rig_1", bleConnected: true });
    expect(s.server).toBe("online");
    expect(C.SetupStatus.parse({ fw: "0.2.0", mode: "touch", wifi: "unset", server: "unset", bleConnected: true }).wifi).toBe("unset");
    expect(C.SetupStatus.safeParse({ fw: "0.2.0", mode: "touch", wifi: "maybe", server: "unset", bleConnected: true }).success).toBe(false);
    expect(C.SetupStatus.parse({ fw: "0.2.0", mode: "touch", wifi: "failed", err: "wrong_password", server: "unset", bleConnected: true }).err)
      .toBe("wrong_password");
  });

  test("Wi-Fi scan list is capped so it fits one characteristic read", () => {
    const n = { ssid: "s".repeat(32), rssi: -127, secure: false };
    const full = { networks: Array.from({ length: C.SETUP_MAX_NETWORKS }, () => n) };
    expect(C.WifiNetworkList.safeParse(full).success).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(full)).length).toBeLessThanOrEqual(C.SETUP_MAX_VALUE_BYTES);
    expect(C.WifiNetworkList.safeParse({ networks: [...full.networks, n] }).success).toBe(false);
  });
});

describe("phone app API (/app/*, setup only; contract change 2026-11-14, Lead)", () => {
  test("bridge token and test tap shapes exist", () => {
    expect(C.AppBridgeTokenResponse.parse({ bridgeToken: "b".repeat(43) }).bridgeToken).toHaveLength(43);
    expect(C.AppTestTapRequest.parse({ x: 0.5, y: 0.5 })).toEqual({ x: 0.5, y: 0.5 });
    expect(C.AppTestTapRequest.safeParse({ x: 1.5, y: 0.5 }).success).toBe(false);
  });

  test("the app has only the setup and Clicker routes; tasks are given on the website", () => {
    expect(C.APP_ROUTES).toEqual({
      status: "GET /app/status",
      setupProgress: "POST /app/setup-progress",
      attach: "POST /app/attach",
      newClicker: "POST /app/clickers",
      bridgeToken: "POST /app/bridge-token",
      useClicker: "POST /app/use-clicker",
      useBoard: "POST /app/use-board",
      detach: "POST /app/detach",
      testTap: "POST /app/test-tap",
      activity: "GET /app/activity",
      sharePrompt: "POST /app/share-prompt",
    });
  });
});

describe("frames carry the layout and say when an app hides itself (contract change 2026-11-14, Lead)", () => {
  test("frame requests ask for the accessibility tree by default", () =>
    expect(C.FrameOptions.parse({}).a11y).toBe(true));

  test("a frame can name the foreground app and flag a hidden (blacked-out) screen", () => {
    const base = { t: "frame", id: "f1", ts: 1, w: 461, h: 1024, jpegB64: "", ocr: [] };
    const f = C.FrameResponse.parse({ ...base, fg: "com.whatsapp", hidden: true });
    expect(f).toMatchObject({ fg: "com.whatsapp", hidden: true });
    expect(C.FrameResponse.parse(base).hidden).toBeUndefined();
    expect(C.FrameMeta.parse({ ts: 1, w: 461, h: 1024, ocr: [], frameKey: "k", fg: "com.whatsapp", hidden: true }).hidden).toBe(true);
  });
});

describe("phones first (contract change 2026-11-14, Lead)", () => {
  test("fwAtLeast compares dotted versions numerically", () => {
    expect(C.fwAtLeast("0.3.0", "0.3.0")).toBe(true);
    expect(C.fwAtLeast("0.10.0", "0.3.0")).toBe(true);
    expect(C.fwAtLeast("0.2.9", "0.3.0")).toBe(false);
    expect(C.fwAtLeast("1.0", "0.3.0")).toBe(true);
    expect(C.fwAtLeast("0.3.0-dev", "0.3.0")).toBe(true);
    expect(C.fwAtLeast(undefined, "0.3.0")).toBe(false);
    expect(C.fwAtLeast("", "0.3.0")).toBe(false);
  });

  test("Clicker features are gated on fw 0.3.0", () => {
    expect(C.clickerFeatures("0.2.0")).toEqual({ selectPhone: false, ui: false, iosAttach: false, unlock: false });
    expect(C.clickerFeatures(C.CLICKER_FEATURES_FW)).toEqual({ selectPhone: true, ui: true, iosAttach: true, unlock: false });
    expect(C.clickerFeatures(C.UNLOCK_FW)).toEqual({ selectPhone: true, ui: true, iosAttach: true, unlock: true });
    expect(C.clickerFeatures(null)).toEqual({ selectPhone: false, ui: false, iosAttach: false, unlock: false });
  });

  test("setup progress keeps only reported steps", () => {
    expect(C.SetupProgress.parse({})).toEqual({});
    expect(C.SetupProgress.safeParse({ board: { state: "done", at: 1 } }).success).toBe(false);
    expect(C.SetupStep.options).toEqual(["linked", "screen", "permissions", "clicker_found", "clicker_connected", "clicker_wifi",
      "clicker_online", "test_tap", "ready"]);
  });

  test("older hellos and statuses still parse", () => {
    expect(C.BridgeHello.safeParse({ t: "hello", role: "bridge", fw: "0.2.0", rigId: "r", mac: "m", mode: "touch", bleConnected: false, freeHeap: 1 }).success).toBe(true);
    expect(C.RigStatus.safeParse({ rigId: "r", paused: false, activeRunId: null, bridge: { online: false, bleConnected: false, lastSeen: null },
      phone: { online: false, lastSeen: null }, phones: [{ id: "p", name: "n", platform: "ios", online: false, active: true, lastSeen: null }] }).success).toBe(true);
  });

  test("a schedule defaults needsPhone to false; a run without phone fields is still valid", () => {
    expect(C.RecipeSchedule.parse({ cron: "* * * * *", rigId: "r" }).needsPhone).toBe(false);
    expect(C.Run.safeParse({ id: "x", rigId: "r", kind: "agent", status: "queued", prompt: "p", recipeId: null, recipeVersion: null,
      summary: null, startedAt: 1, endedAt: null }).success).toBe(true);
  });

  test("legacy rigId still starts a run; neither id is rejected", () => {
    expect(C.StartRunRequest.safeParse({ rigId: "r", prompt: "p" }).success).toBe(true);
    expect(C.StartRunRequest.safeParse({ prompt: "p" }).success).toBe(false);
    expect(C.ScheduleRequest.safeParse({ cron: null }).success).toBe(true);
  });

  test("needs_clicker is a 409", () => expect(C.HUB_ERROR_STATUS.needs_clicker).toBe(409));
  test("moved close code", () => expect(C.HUB_CLOSE.moved).toBe(4005));
  test("Clicker mode per phone kind", () => expect(C.MODE_FOR_PLATFORM).toEqual({ android: "touch", ios: "abs_mouse" }));
});
