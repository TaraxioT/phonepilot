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
      "CommandInput", "StartAgentRun"]) {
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
test("cmd envelope id must be a 26-char ULID-length string", () =>
  expect(C.CmdEnvelope.safeParse({ t: "cmd", id: "short", cmd: { op: "status" } }).success).toBe(false));
test("SYSTEM_KEYS entries are valid device commands", () => {
  for (const platform of ["ios", "android"] as const) {
    for (const cmds of Object.values(C.SYSTEM_KEYS[platform])) {
      for (const cmd of cmds ?? []) expect(C.DeviceCommand.safeParse(cmd).success).toBe(true);
    }
  }
});
test("android has no keyboard_toggle and ios has no back", () => {
  expect(C.SYSTEM_KEYS.ios.back).toBeUndefined();
  expect(C.SYSTEM_KEYS.android.keyboard_toggle).toBeUndefined();
});
