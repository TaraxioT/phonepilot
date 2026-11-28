import { env } from "cloudflare:workers";
import { ApiError, HubError } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { withJsonErrors } from "../src/env.js";

const ctx = {} as ExecutionContext;
const req = new Request("https://phonepilot.test/internal/rigs/r1/status");

describe("error contract", () => {
  it("HUB_BASE_URL is configured for the local agent runner", () => {
    expect(["http:", "https:"]).toContain(new URL(env.HUB_BASE_URL).protocol);
  });

  it("a thrown HubError becomes ApiError JSON with its mapped status", async () => {
    const res = await withJsonErrors(async () => { throw new HubError("paused", "rig is paused"); })(req, env, ctx);
    expect(res.status).toBe(409);
    expect(ApiError.parse(await res.json())).toEqual({ error: "paused", detail: "paused: rig is paused" });
  });

  it("an RPC-flattened hub error keeps its code", async () => {
    const res = await withJsonErrors(async () => { throw new Error("phone_offline: no phone socket"); })(req, env, ctx);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "phone_offline" });
  });

  it("any other exception becomes a JSON 500, not an HTML error page", async () => {
    const res = await withJsonErrors(async () => { throw new TypeError("x is undefined"); })(req, env, ctx);
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toMatchObject({ error: "internal" });
  });
});
