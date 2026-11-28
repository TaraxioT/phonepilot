// Lane C (C6): phone app API under /app/* — phone-token auth, outside Cloudflare Access.
import { env, exports } from "cloudflare:workers";
import { ApiError, AppBridgeTokenResponse, DeviceAck, RigStatus } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { verifyRigToken } from "../src/auth.js";
import { hubFor } from "../src/hub/client.js";
import { autoAck, openBridge, openSocket } from "./hub/sockets.js";
import { BASE, createRig } from "./routes/helpers.js";

function app(path: string, rigId: string | null, token: string | null, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (rigId !== null) headers.set("X-Rig-Id", rigId);
  if (token !== null) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return exports.default.fetch(`${BASE}${path}`, { ...init, headers });
}

async function expectError(res: Response, status: number, code: string): Promise<void> {
  expect(res.status).toBe(status);
  expect(res.headers.get("Content-Type")).toContain("application/json");
  expect(ApiError.parse(await res.json()).error).toBe(code);
}

describe("/app auth", () => {
  it("rejects a missing, wrong or swapped token with 401 JSON", async () => {
    const rig = await createRig();
    await expectError(await app("/app/status", rig.rigId, null), 401, "unauthorized");
    await expectError(await app("/app/status", rig.rigId, "nope"), 401, "unauthorized");
    // The bridge token is not a phone credential.
    await expectError(await app("/app/status", rig.rigId, rig.bridgeToken), 401, "unauthorized");
  });

  it("the token alone identifies the phone: X-Rig-Id is ignored (missing, unknown, or another Clicker's)", async () => {
    const rig = await createRig();
    const other = await createRig();
    for (const header of [null, "no-such-rig", other.rigId]) {
      const res = await app("/app/status", header, rig.phoneToken);
      expect(res.status).toBe(200);
      const status = RigStatus.parse(await res.json());
      expect(status.rigId).toBe(rig.rigId);
      expect(status.you).toBe(`ph_${rig.rigId}`);
    }
    // Another phone's token opens that phone's hub, whatever X-Rig-Id says.
    const res = await app("/app/status", rig.rigId, other.phoneToken);
    expect(RigStatus.parse(await res.json()).rigId).toBe(other.rigId);
  });

  it("does not accept a Cloudflare Access session instead of the phone token", async () => {
    const rig = await createRig();
    const res = await exports.default.fetch(`${BASE}/app/status`, { headers: { "X-Rig-Id": rig.rigId, "Cf-Access-Jwt-Assertion": "x" } });
    await expectError(res, 401, "unauthorized");
  });

  it("checks auth before the route: unknown paths and methods are 401 without a token, 404 with one", async () => {
    const rig = await createRig();
    await expectError(await app("/app/nope", rig.rigId, null), 401, "unauthorized");
    await expectError(await app("/app/nope", rig.rigId, rig.phoneToken), 404, "not_found");
    await expectError(await app("/app/status", rig.rigId, rig.phoneToken, { method: "POST" }), 404, "not_found");
  });
});

describe("GET /app/status", () => {
  it("returns the rig's RigStatus", async () => {
    const rig = await createRig();
    const res = await app("/app/status", rig.rigId, rig.phoneToken);
    expect(res.status).toBe(200);
    const status = RigStatus.parse(await res.json());
    expect(status.rigId).toBe(rig.rigId);
    expect(status.bridge.online).toBe(false);
    expect(status.you).toBe(`ph_${rig.rigId}`); // the calling phone (the rig's first)

    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    await bridge.next(() => false, 50).catch(() => undefined);
    const online = RigStatus.parse(await (await app("/app/status", rig.rigId, rig.phoneToken)).json());
    expect(online.bridge.online).toBe(true);
    expect(online.bridge.fw).toBe("0.2.0");
    bridge.ws.close();
  });
});

describe("POST /app/bridge-token", () => {
  it("issues a new bridge token once; the old one stops working and the phone token keeps working", async () => {
    const rig = await createRig();
    const res = await app("/app/bridge-token", rig.rigId, rig.phoneToken, { method: "POST" });
    expect(res.status).toBe(200);
    const { bridgeToken } = AppBridgeTokenResponse.parse(await res.json());
    expect(bridgeToken).not.toBe(rig.bridgeToken);
    expect(bridgeToken.length).toBeGreaterThanOrEqual(40);

    expect(await verifyRigToken(env, rig.rigId, "bridge", bridgeToken)).toBe(true);
    expect(await verifyRigToken(env, rig.rigId, "bridge", rig.bridgeToken)).toBe(false);
    expect(await verifyRigToken(env, rig.rigId, "phone", rig.phoneToken)).toBe(true);

    // The old token can no longer open the bridge socket; the new one can.
    await expect(openSocket(`/ws/bridge?rig=${rig.rigId}`, { Authorization: `Bearer ${rig.bridgeToken}` })).rejects.toThrow(/401/);
    const bridge = await openBridge(rig.rigId, bridgeToken);
    bridge.ws.close();

    // Each call rotates again.
    const again = AppBridgeTokenResponse.parse(await (await app("/app/bridge-token", rig.rigId, rig.phoneToken, { method: "POST" })).json());
    expect(again.bridgeToken).not.toBe(bridgeToken);
  });

  it("closes the bridge socket that was using the old token", async () => {
    const rig = await createRig();
    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    await bridge.next(() => false, 50).catch(() => undefined);
    expect((await hubFor(env, rig.rigId).status()).bridge.online).toBe(true);

    const res = await app("/app/bridge-token", rig.rigId, rig.phoneToken, { method: "POST" });
    expect(res.status).toBe(200);
    const closed = await bridge.closed;
    expect(closed.code).toBe(4001);
    expect((await hubFor(env, rig.rigId).status()).bridge.online).toBe(false);
  });

  it("does not rotate with a bad token", async () => {
    const rig = await createRig();
    await expectError(await app("/app/bridge-token", rig.rigId, "nope", { method: "POST" }), 401, "unauthorized");
    expect(await verifyRigToken(env, rig.rigId, "bridge", rig.bridgeToken)).toBe(true);
  });
});

describe("POST /app/test-tap", () => {
  it("sends one tap through the bridge and returns its DeviceAck", async () => {
    const rig = await createRig();
    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    autoAck(bridge);
    const res = await app("/app/test-tap", rig.rigId, rig.phoneToken, { method: "POST", body: JSON.stringify({ x: 0.5, y: 0.25 }) });
    expect(res.status).toBe(200);
    const ack = DeviceAck.parse(await res.json());
    expect(ack.ok).toBe(true);
    const cmds = bridge.all<{ t: string; cmd: Record<string, unknown> }>((m) => m.t === "cmd");
    expect(cmds).toHaveLength(1);
    expect(cmds[0]!.cmd).toMatchObject({ op: "tap", x: 0.5, y: 0.25 });
    bridge.ws.close();
  });

  it("returns a failed ack as a 200 DeviceAck with ok:false", async () => {
    const rig = await createRig();
    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    autoAck(bridge, () => "ble_disconnected");
    const res = await app("/app/test-tap", rig.rigId, rig.phoneToken, { method: "POST", body: JSON.stringify({ x: 0.1, y: 0.9 }) });
    expect(res.status).toBe(200);
    expect(DeviceAck.parse(await res.json())).toMatchObject({ ok: false, err: "ble_disconnected" });
    bridge.ws.close();
  });

  it("is 503 bridge_offline with no board connected", async () => {
    const rig = await createRig();
    await expectError(await app("/app/test-tap", rig.rigId, rig.phoneToken, { method: "POST", body: JSON.stringify({ x: 0.5, y: 0.5 }) }),
      503, "bridge_offline");
  });

  it("rejects out-of-range or missing coordinates with 400", async () => {
    const rig = await createRig();
    for (const b of [{ x: 1.5, y: 0.5 }, { x: 0.5 }, { x: "0.5", y: 0.5 }]) {
      await expectError(await app("/app/test-tap", rig.rigId, rig.phoneToken, { method: "POST", body: JSON.stringify(b) }), 400, "bad_request");
    }
    await expectError(await app("/app/test-tap", rig.rigId, rig.phoneToken, { method: "POST", body: "not json" }), 400, "bad_request");
  });

  it("refuses while a run holds the rig (busy); while the AI is stopped (paused) it is the person's own tap and goes through", async () => {
    const rig = await createRig();
    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    autoAck(bridge);
    const hub = hubFor(env, rig.rigId);
    expect(await hub.claimRun("01RUNHOLDINGTHERIG0000000")).toBe(true);
    await expectError(await app("/app/test-tap", rig.rigId, rig.phoneToken, { method: "POST", body: JSON.stringify({ x: 0.5, y: 0.5 }) }),
      409, "busy");
    await hub.releaseRun("01RUNHOLDINGTHERIG0000000");
    expect(bridge.all((m) => m.t === "cmd" && (m.cmd as { op: string }).op === "tap")).toHaveLength(0);
    await hub.stop();
    const res = await app("/app/test-tap", rig.rigId, rig.phoneToken, { method: "POST", body: JSON.stringify({ x: 0.5, y: 0.5 }) });
    expect(res.status).toBe(200);
    expect(DeviceAck.parse(await res.json()).ok).toBe(true);
    expect(bridge.all((m) => m.t === "cmd" && (m.cmd as { op: string }).op === "tap")).toHaveLength(1);
    bridge.ws.close();
  });
});
