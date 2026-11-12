import { hubErrorCode } from "@esp-auto/contracts";
import { describe, expect, it } from "vitest";
import { HttpHubClient } from "../src/hubHttp.js";
import { InternalApi } from "../src/internalApi.js";

function fakeApi(respond: (req: Request) => Response | Promise<Response>) {
  const requests: { req: Request; body: unknown }[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const body = req.body ? await req.clone().json() : undefined;
    requests.push({ req, body });
    return respond(req);
  };
  return { api: new InternalApi("https://hub.test", "tok", f as typeof fetch), requests };
}

describe("HttpHubClient", () => {
  it("sendCommand posts CommandInput with the runId to /internal/rigs/:rigId/commands", async () => {
    const ack = { t: "ack", id: "01J0000000000000000000000A", ok: true, durMs: 60 };
    const { api, requests } = fakeApi(() => Response.json(ack));
    const hub = new HttpHubClient(api, "rig 1", "run_01");
    expect(await hub.sendCommand({ cmd: { op: "tap", x: 0.5, y: 0.5 } })).toEqual(ack);
    expect(requests[0]!.req.url).toBe("https://hub.test/internal/rigs/rig%201/commands");
    expect(requests[0]!.body).toEqual({ cmd: { op: "tap", x: 0.5, y: 0.5 }, runId: "run_01" });
  });

  it("getFrame decodes the JPEG and keeps the frame metadata", async () => {
    const meta = { ts: 1, w: 400, h: 800, ocr: [], frameKey: "frames/r/20261112/x.jpg" };
    const { api, requests } = fakeApi(() => Response.json({ frame: meta, jpegB64: Buffer.from([1, 2, 3]).toString("base64") }));
    const frame = await new HttpHubClient(api, "r", "run_01").getFrame({ maxSide: 768 });
    expect(frame).toMatchObject(meta);
    expect([...frame.jpeg]).toEqual([1, 2, 3]);
    expect(requests[0]!.body).toEqual({ maxSide: 768, runId: "run_01" });
  });

  it("getFrame surfaces phone_offline for hubErrorCode", async () => {
    const { api } = fakeApi(() => Response.json({ error: "phone_offline", detail: "phone_offline: no phone socket" }, { status: 503 }));
    const err = await new HttpHubClient(api, "r").getFrame({}).catch((e: unknown) => e);
    expect(hubErrorCode(err)).toBe("phone_offline");
  });

  it("setClipboard posts the text; status reads RigStatus", async () => {
    const status = { rigId: "r", paused: false, activeRunId: null, bridge: { online: true, mode: "touch", bleConnected: true, lastSeen: 1 },
      phone: { online: true, platform: "android", lastSeen: 1 } };
    const { api, requests } = fakeApi((req) => (req.method === "GET" ? Response.json(status) : new Response(null, { status: 204 })));
    const hub = new HttpHubClient(api, "r");
    await hub.setClipboard("héllo");
    expect(requests[0]!.body).toEqual({ text: "héllo" });
    expect(await hub.status()).toEqual(status);
    expect(new URL(requests[1]!.req.url).pathname).toBe("/internal/rigs/r/status");
  });
});

describe("InternalApi agent endpoints", () => {
  it("saveRecipe, createApproval and waitApproval hit the contract routes", async () => {
    const { api, requests } = fakeApi((req) => {
      const p = new URL(req.url).pathname;
      if (p === "/internal/recipes") return Response.json({ recipeId: "rcp_1", version: 1 });
      if (p === "/internal/approvals") return Response.json({ approvalId: "ap_1" }, { status: 201 });
      return Response.json({ status: "approved" });
    });
    const draft = { name: "x", platform: "ios" as const, params: {}, steps: [{ op: "wait" as const, ms: 1 }] };
    expect(await api.saveRecipe({ runId: "run_01", draft })).toEqual({ recipeId: "rcp_1", version: 1 });
    expect(await api.createApproval({ runId: "run_01", rigId: "r", summary: "Send", frameKey: null })).toEqual({ approvalId: "ap_1" });
    expect(await api.waitApproval("ap 1", 25000)).toEqual({ status: "approved" });
    expect(requests[2]!.req.url).toBe("https://hub.test/internal/approvals/ap%201?waitMs=25000");
  });
});
