import { hubErrorCode } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { InternalApi } from "../src/internalApi.js";

function fakeFetch(respond: (req: Request) => Response) {
  const requests: Request[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    requests.push(req);
    return respond(req);
  };
  return { f: f as typeof fetch, requests };
}

describe("InternalApi", () => {
  it("sends the bearer token and JSON body to HUB_BASE_URL", async () => {
    const { f, requests } = fakeFetch(() => new Response(null, { status: 204 }));
    const api = new InternalApi("https://hub.test/", "tok", f);
    await api.postEvent("run 1", { type: "status", status: "running" });
    const req = requests[0]!;
    expect(req.url).toBe("https://hub.test/internal/runs/run%201/events");
    expect(req.method).toBe("POST");
    expect(req.headers.get("authorization")).toBe("Bearer tok");
    expect(await req.json()).toEqual({ type: "status", status: "running" });
  });

  it("surfaces ApiError codes as '<code>: <detail>' so hubErrorCode works", async () => {
    const { f } = fakeFetch(() => Response.json({ error: "phone_offline", detail: "phone_offline: no phone socket" }, { status: 503 }));
    const err = await new InternalApi("https://hub.test", "tok", f).call("POST", "/internal/rigs/r/frame", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("phone_offline: no phone socket");
    expect(hubErrorCode(err)).toBe("phone_offline");
  });

  it("adds the code when the detail lacks it, and maps non-JSON errors to internal", async () => {
    const a = fakeFetch(() => Response.json({ error: "paused", detail: "rig is paused" }, { status: 409 }));
    expect(((await new InternalApi("https://h", "t", a.f).call("GET", "/x").catch((e) => e)) as Error).message).toBe("paused: rig is paused");
    const b = fakeFetch(() => Response.json({ error: "busy" }, { status: 429 }));
    expect(((await new InternalApi("https://h", "t", b.f).call("GET", "/x").catch((e) => e)) as Error).message).toBe("busy");
    const c = fakeFetch(() => new Response("<html>bad gateway</html>", { status: 502 }));
    const err = await new InternalApi("https://h", "t", c.f).call("GET", "/x").catch((e) => e);
    expect(hubErrorCode(err)).toBe("internal");
    expect((err as Error).message).toContain("502");
  });

  it("returns parsed JSON on success", async () => {
    const { f } = fakeFetch(() => Response.json({ approvalId: "ap_1" }, { status: 201 }));
    expect(await new InternalApi("https://h", "t", f).call("POST", "/internal/approvals", {})).toEqual({ approvalId: "ap_1" });
  });

  it("a Worker call that never answers fails after the timeout instead of hanging the run", async () => {
    const hang = ((_: unknown, init?: RequestInit) => new Promise<Response>((_r, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    })) as typeof fetch;
    const err = await new InternalApi("https://hub.test", "tok", hang, 50).call("POST", "/internal/rigs/r/frame", {}).catch((e: unknown) => e);
    expect((err as Error).message).toBe("internal: POST /internal/rigs/r/frame got no answer within 0.05 s");
  });

  it("a caller's signal (the run's cancel) ends an approval long-poll at once, well before its timeout", async () => {
    const hang = ((_: unknown, init?: RequestInit) => new Promise<Response>((_r, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    })) as typeof fetch;
    const ctl = new AbortController();
    const started = Date.now();
    const p = new InternalApi("https://hub.test", "tok", hang).waitApproval("ap_1", 25_000, ctl.signal).catch((e: unknown) => e);
    setTimeout(() => ctl.abort(), 10);
    const err = await p;
    expect(Date.now() - started).toBeLessThan(1000);
    expect((err as Error).message).toBe("internal: GET /internal/approvals/ap_1 was cancelled");
  });
});
