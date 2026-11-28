import { DeviceAck, RigStatus } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { autoAck, openBridge } from "../hub/sockets.js";
import { createRig, internal } from "./helpers.js";

const post = (path: string, data: unknown) => internal(path, { method: "POST", body: JSON.stringify(data) });

describe("internal API: commands and status", () => {
  it("POST /internal/rigs/:id/commands validates with CommandInput (400 on bad body)", async () => {
    const rig = await createRig();
    const res = await post(`/internal/rigs/${rig.rigId}/commands`, { cmd: { op: "tap", x: 1.5, y: 0 } });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "bad_request" });
    expect((await internal(`/internal/rigs/${rig.rigId}/commands`, { method: "POST", body: "nope" })).status).toBe(400);
  });

  it("POST /internal/rigs/:id/commands returns the DeviceAck", async () => {
    const rig = await createRig();
    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    autoAck(bridge);
    const res = await post(`/internal/rigs/${rig.rigId}/commands`, { cmd: { op: "tap", x: 0.5, y: 0.5 } });
    expect(res.status).toBe(200);
    expect(DeviceAck.parse(await res.json()).ok).toBe(true);
  });

  it("bridge offline → 503 bridge_offline", async () => {
    const rig = await createRig();
    const res = await post(`/internal/rigs/${rig.rigId}/commands`, { cmd: { op: "tap", x: 0.5, y: 0.5 } });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "bridge_offline" });
  });

  it("unknown rig → 404", async () => {
    expect((await internal("/internal/rigs/nope/status")).status).toBe(404);
  });

  it("GET /internal/rigs/:id/status returns RigStatus", async () => {
    const rig = await createRig();
    const res = await internal(`/internal/rigs/${rig.rigId}/status`);
    expect(RigStatus.parse(await res.json())).toMatchObject({ rigId: rig.rigId, bridge: { online: false } });
  });
});
