import { hubErrorCode, USER_ACTIONS_HEADER } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import {
  AUTO_WAKE_HTTP_MS, HttpHubClient, TASK_HTTP_TIMEOUT_MS, UNLOCK_HTTP_TIMEOUT_MS, WAKE_HTTP_TIMEOUT_MS, waitHttpTimeoutMs,
} from "../src/hubHttp.js";
import { HTTP_TIMEOUT_MS } from "../src/internalApi.js";
import type { OwnerAction } from "../src/userActions.js";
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

describe("HttpHubClient trees, waits and screenshots", () => {
  const tree = { ts: 5, w: 1080, h: 2340, a11y: [{ id: "1", text: "Send", cls: "Button", clickable: true, editable: false, x: 0.8, y: 0.9, w: 0.1, h: 0.05 }],
    fg: "com.whatsapp", settled: true };

  it("getTree posts TreeOptions with the runId to /tree and parses the snapshot", async () => {
    const { api, requests } = fakeApi(() => Response.json(tree));
    expect(await new HttpHubClient(api, "r", "run_01").getTree({ quietMs: 150 })).toEqual(tree);
    expect(new URL(requests[0]!.req.url).pathname).toBe("/internal/rigs/r/tree");
    expect(requests[0]!.body).toEqual({ quietMs: 150, runId: "run_01" });
  });

  it("getTree surfaces unsupported_on_platform", async () => {
    const { api } = fakeApi(() => Response.json({ error: "unsupported_on_platform", detail: "accessibility service off" }, { status: 422 }));
    expect(hubErrorCode(await new HttpHubClient(api, "r").getTree().catch((e: unknown) => e))).toBe("unsupported_on_platform");
  });

  it("waitText posts the request to /wait and parses { hit, tree }", async () => {
    const { api, requests } = fakeApi(() => Response.json({ hit: true, tree }));
    const r = await new HttpHubClient(api, "r", "run_01").waitText({ text: "Send", timeoutMs: 20_000 });
    expect(r).toEqual({ hit: true, tree });
    expect(new URL(requests[0]!.req.url).pathname).toBe("/internal/rigs/r/wait");
    expect(requests[0]!.body).toEqual({ text: "Send", timeoutMs: 20_000, runId: "run_01" });
  });

  it("waitText's HTTP timeout covers the wait and the settle plus the usual timeout and a wake on the hub", async () => {
    expect(waitHttpTimeoutMs({ timeoutMs: 60_000, maxSettleMs: 5000 })).toBe(60_000 + 5000 + 30_000 + 65_000);
    expect(waitHttpTimeoutMs({})).toBe(10_000 + 1500 + 30_000 + 65_000);
    // A 0.1 s client timeout would cut a 0.2 s phone-side wait short if waitText used it.
    const slow = async (input: string | URL | Request, init?: RequestInit) => {
      await new Promise((r) => setTimeout(r, 200));
      if (init?.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "TimeoutError" });
      return Response.json({ hit: false, tree });
    };
    const api = new InternalApi("https://hub.test", "tok", slow as typeof fetch, 100);
    expect(await new HttpHubClient(api, "r").waitText({ text: "x", timeoutMs: 0, maxSettleMs: 0 })).toMatchObject({ hit: false });
  });

  it("saveScreenshot posts to /screenshot and returns the file name", async () => {
    const { api, requests } = fakeApi(() => Response.json({ name: "Screenshot_1.png" }));
    expect(await new HttpHubClient(api, "r", "run_01").saveScreenshot()).toEqual({ name: "Screenshot_1.png" });
    expect(new URL(requests[0]!.req.url).pathname).toBe("/internal/rigs/r/screenshot");
    expect(requests[0]!.body).toEqual({ runId: "run_01" });
  });

  it("launchApp posts { name, runId } to /launch and parses { pkg, label }", async () => {
    const { api, requests } = fakeApi(() => Response.json({ pkg: "com.whatsapp", label: "WhatsApp" }));
    expect(await new HttpHubClient(api, "r", "run_01").launchApp({ name: "WhatsApp" })).toEqual({ pkg: "com.whatsapp", label: "WhatsApp" });
    expect(new URL(requests[0]!.req.url).pathname).toBe("/internal/rigs/r/launch");
    expect(requests[0]!.body).toEqual({ name: "WhatsApp", runId: "run_01" });
  });

  it("launchApp keeps not_found / bad_request from the phone, but a Worker without the route is unsupported_on_platform", async () => {
    const err = (error: string, detail: string, status: number) => fakeApi(() => Response.json({ error, detail }, { status })).api;
    const fail = (api: InternalApi) => new HttpHubClient(api, "r").launchApp({ name: "Signal" }).then(() => new Error("resolved"), (e: unknown) => e as Error);
    const noApp = await fail(err("not_found", "no app called Signal on the phone", 404));
    expect(hubErrorCode(noApp)).toBe("not_found");
    expect(noApp.message).toContain("no app called Signal");
    expect(hubErrorCode(await fail(err("bad_request", "several apps match Signal: A (a), B (b)", 400)))).toBe("bad_request");
    const old = await fail(err("not_found", "POST /internal/rigs/r/launch", 404));
    expect(hubErrorCode(old)).toBe("unsupported_on_platform");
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

describe("HttpHubClient user actions header and bring-up routes", () => {
  const ack = { t: "ack", id: "01J0000000000000000000000A", ok: true, durMs: 60 };
  const header = (v: unknown) => ({ [USER_ACTIONS_HEADER]: encodeURIComponent(JSON.stringify(v)) });
  const status = { rigId: "r", paused: false, activeRunId: "run_01", bridge: { online: true, mode: "touch", bleConnected: true, lastSeen: 1 },
    phone: { online: true, platform: "android", lastSeen: 1 } };

  function client(respond: (req: Request) => Response) {
    const got: OwnerAction[][] = [];
    const { api, requests } = fakeApi(respond);
    const hub = new HttpHubClient(api, "r", "run_01", { onUserActions: (a) => void got.push(a) });
    return { hub, got, requests };
  }

  it("parses the header on every answer and hands the actions on, oldest first", async () => {
    const actions = [{ ts: 20, cmd: { op: "type", text: "hi", charDelayMs: 25 }, ok: true }, { ts: 10, cmd: { op: "tap", x: 0.5, y: 0.5, holdMs: 60 }, ok: true }];
    const { hub, got } = client(() => Response.json(ack, { headers: header({ actions }) }));
    await hub.sendCommand({ cmd: { op: "tap", x: 0.1, y: 0.1 } });
    expect(got).toEqual([[actions[1], actions[0]]]);
  });

  it("no header or an empty list: nothing is handed on", async () => {
    const { hub, got } = client((req) => (new URL(req.url).pathname.endsWith("/commands")
      ? Response.json(ack) : Response.json(ack, { headers: header({ actions: [] }) })));
    await hub.sendCommand({ cmd: { op: "tap", x: 0.1, y: 0.1 } });
    await hub.sendCommand({ cmd: { op: "tap", x: 0.1, y: 0.1 }, runId: "x" });
    expect(got).toEqual([]);
  });

  it("a malformed header is ignored and the call still succeeds", async () => {
    for (const bad of ["%E0%A4%A", "not json", encodeURIComponent("{\"actions\":5}"), encodeURIComponent("[1,2]")]) {
      const { hub, got } = client(() => Response.json(ack, { headers: { [USER_ACTIONS_HEADER]: bad } }));
      expect(await hub.sendCommand({ cmd: { op: "tap", x: 0.1, y: 0.1 } })).toEqual(ack);
      expect(got, bad).toEqual([]);
    }
  });

  it("is read on error answers too", async () => {
    const actions = [{ ts: 1, cmd: { op: "consumer", usage: "HOME" }, ok: true }];
    const { hub, got } = client(() => Response.json({ error: "phone_offline", detail: "gone" }, { status: 503, headers: header({ actions }) }));
    await hub.getFrame({}).catch(() => undefined);
    expect(got).toEqual([actions]);
  });

  it("wake and unlock post the runId to their routes, allow a minute's bring-up, and read RigStatus", async () => {
    const { hub, requests } = client(() => Response.json(status));
    expect(await hub.wake()).toEqual(status);
    expect(await hub.unlock({ runId: "run_01" })).toEqual(status);
    expect(new URL(requests[0]!.req.url).pathname).toBe("/internal/rigs/r/wake");
    expect(new URL(requests[1]!.req.url).pathname).toBe("/internal/rigs/r/unlock");
    expect(requests.map((r) => r.body)).toEqual([{ runId: "run_01" }, { runId: "run_01" }]);
    expect(WAKE_HTTP_TIMEOUT_MS).toBeGreaterThanOrEqual(70_000);
    expect(UNLOCK_HTTP_TIMEOUT_MS).toBeGreaterThan(30_000);
  });

  it("phone_locked from unlock surfaces for hubErrorCode", async () => {
    const { hub } = client(() => Response.json({ error: "phone_locked", detail: "no unlock code saved" }, { status: 409 }));
    expect(hubErrorCode(await hub.unlock().catch((e: unknown) => e))).toBe("phone_locked");
  });
});

describe("HttpHubClient: requests that may wake the phone on the hub", () => {
  const tree = { ts: 5, w: 1080, h: 2340, a11y: [], fg: "com.whatsapp", settled: true };
  const ack = { t: "ack", id: "01J0000000000000000000000A", ok: true, durMs: 60 };
  const answers: Record<string, unknown> = {
    commands: ack, frame: { frame: { ts: 1, w: 4, h: 8, ocr: [], frameKey: "k" }, jpegB64: "" }, tree,
    screenshot: { name: "shot.jpg" }, launch: { pkg: "com.whatsapp", label: "WhatsApp" },
  };
  /** Answers after 200 ms; the client's own default timeout is 100 ms, so only a call with a longer timeout gets through. */
  const slowApi = () => new InternalApi("https://hub.test", "tok", (async (input: string | URL | Request, init?: RequestInit) => {
    await new Promise((r) => setTimeout(r, 200));
    if (init?.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "TimeoutError" });
    const route = new URL(String(input instanceof Request ? input.url : input)).pathname.split("/").pop()!;
    return route === "clipboard" ? new Response(null, { status: 204 }) : Response.json(answers[route] ?? {});
  }) as typeof fetch, 100);

  it("the wake allowance is the hub's 60 s bring-up plus 5 s: 95 s in all", () => {
    expect(AUTO_WAKE_HTTP_MS).toBe(65_000);
    expect(TASK_HTTP_TIMEOUT_MS).toBe(HTTP_TIMEOUT_MS + 65_000);
  });

  it("frame, tree, screenshot, launch and commands allow TASK_HTTP_TIMEOUT_MS, not the usual timeout", async () => {
    const hub = new HttpHubClient(slowApi(), "r", "run_01");
    await expect(hub.sendCommand({ cmd: { op: "tap", x: 0.5, y: 0.5 } })).resolves.toEqual(ack);
    await expect(hub.getFrame({})).resolves.toMatchObject({ frameKey: "k" });
    await expect(hub.getTree()).resolves.toEqual(tree);
    await expect(hub.saveScreenshot()).resolves.toEqual({ name: "shot.jpg" });
    await expect(hub.launchApp({ name: "WhatsApp" })).resolves.toEqual({ pkg: "com.whatsapp", label: "WhatsApp" });
  });

  it("clipboard and status, which never wake the phone, keep the usual timeout", async () => {
    const hub = new HttpHubClient(slowApi(), "r", "run_01");
    await expect(hub.setClipboard("x")).rejects.toThrow(/got no answer within 0.1 s/);
    await expect(hub.status()).rejects.toThrow(/got no answer within 0.1 s/);
  });
});
