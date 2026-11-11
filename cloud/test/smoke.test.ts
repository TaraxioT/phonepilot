import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import "../src/index.js"; // rerun tests when main changes

describe("worker skeleton", () => {
  it.each([
    "/api/rigs",
    "/internal/rigs/r1/status",
  ])("lane C route %s is implemented and refuses unauthenticated callers (401)", async (path) => {
    const res = await exports.default.fetch(`https://esp-auto.test${path}`);
    expect(res.status).toBe(401);
  });

  it("GET / returns the placeholder HTML", async () => {
    const res = await exports.default.fetch("https://esp-auto.test/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("esp-auto");
  });

  it.each([
    ["/ws/bridge?rig=r1", 501],
    ["/api/recipes", 501],
    ["/hooks/recipes/x/run", 501],
    ["/internal/recipes", 501],
  ])("%s is routed to a lane stub (%i)", async (path, status) => {
    const res = await exports.default.fetch(`https://esp-auto.test${path}`, { method: path.startsWith("/hooks") ? "POST" : "GET" });
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ error: "not_implemented" });
  });
});
