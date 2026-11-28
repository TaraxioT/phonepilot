import { env } from "cloudflare:workers";
import { RigListResponse } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../../src/auth.js";
import { api, BASE, createRig } from "./helpers.js";

describe("rig management", () => {
  it("POST /api/rigs returns tokens once and stores only hashes", async () => {
    const rig = await createRig("android", "pixel");
    const row = await env.DB.prepare("SELECT * FROM rigs WHERE id = ?").bind(rig.rigId).first<Record<string, unknown>>();
    expect(row).toMatchObject({ name: "pixel", platform: "android" });
    expect(row!.bridge_token_hash).not.toBe(rig.bridgeToken);
    expect(row!.bridge_token_hash).toBe(await sha256Hex(rig.bridgeToken));
    expect(row!.phone_token_hash).toBe(await sha256Hex(rig.phoneToken));
    expect(rig.bridgeToken).not.toBe(rig.phoneToken);
    expect(JSON.stringify(row)).not.toContain(rig.bridgeToken);
  });

  it("phonePairingUri matches phonebridge://pair?u=…&r=…&t=…", async () => {
    const rig = await createRig();
    expect(rig.phonePairingUri).toMatch(/^phonebridge:\/\/pair\?u=[^&]+&r=[^&]+&t=[^&]+$/);
    const q = new URL(rig.phonePairingUri.replace("phonebridge://pair", "https://x/pair")).searchParams;
    expect(q.get("u")).toBe(BASE);
    expect(q.get("r")).toBe(rig.rigId);
    expect(q.get("t")).toBe(rig.phoneToken);
  });

  it("POST /api/rigs with a bad body → 400", async () => {
    const res = await api("/api/rigs", { method: "POST", body: JSON.stringify({ name: "x", platform: "windows" }) });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "bad_request" });
  });

  it("GET /api/rigs lists rigs with a status, without tokens", async () => {
    const rig = await createRig("ios", "iphone");
    const res = await api("/api/rigs");
    const list = RigListResponse.parse(await res.json());
    const found = list.rigs.find((r) => r.id === rig.rigId);
    expect(found).toMatchObject({ name: "iphone", platform: "ios", status: { rigId: rig.rigId, bridge: { online: false } } });
    expect(JSON.stringify(list)).not.toContain(rig.bridgeToken);
  });
});
