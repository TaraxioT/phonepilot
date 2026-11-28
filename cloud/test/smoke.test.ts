import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import "../src/index.js"; // rerun tests when main changes

describe("worker skeleton", () => {
  it.each([
    "/api/rigs",
    "/internal/rigs/r1/status",
    "/ws/bridge?rig=r1",
  ])("lane C route %s is implemented and refuses unauthenticated callers (401)", async (path) => {
    const res = await exports.default.fetch(`https://phonepilot.test${path}`);
    expect(res.status).toBe(401);
  });

  it.each([
    ["GET", "/api/recipes"],
    ["POST", "/hooks/recipes/x/run"],
    ["POST", "/internal/recipes"],
  ])("lane R route %s %s is implemented and refuses unauthenticated callers (401)", async (method, path) => {
    const res = await exports.default.fetch(`https://phonepilot.test${path}`, { method });
    expect(res.status).toBe(401);
  });

  it("GET / serves web/dist/index.html (the built website, or scripts/ensure-web-dist.mjs's placeholder)", async () => {
    const res = await exports.default.fetch("https://phonepilot.test/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>Phonepilot</title>");
  });
});
