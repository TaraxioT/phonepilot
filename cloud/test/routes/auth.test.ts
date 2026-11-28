import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { requireAccess, verifyRigToken } from "../../src/auth.js";
import { accessJwt, api, BASE, createRig, internal } from "./helpers.js";

describe("auth", () => {
  it("api without Access JWT → 401", async () => {
    const res = await exports.default.fetch(`${BASE}/api/rigs`);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: "unauthorized" });
  });

  it("api with a valid Access JWT → 200", async () => {
    expect((await api("/api/rigs")).status).toBe(200);
  });

  it.each([
    ["wrong audience", { aud: ["someone-else"] }],
    ["wrong issuer", { iss: "https://evil.cloudflareaccess.com" }],
    ["expired", { exp: Math.floor(Date.now() / 1000) - 10 }],
  ])("api with %s → 401", async (_, claims) => {
    const res = await exports.default.fetch(`${BASE}/api/rigs`, { headers: { "Cf-Access-Jwt-Assertion": await accessJwt(claims) } });
    expect(res.status).toBe(401);
  });

  it("ACCESS_AUD may list several AUD tags; a token whose aud includes any of them passes", async () => {
    const req = async (aud: string[]) => new Request(`${BASE}/api/rigs`, { headers: { "Cf-Access-Jwt-Assertion": await accessJwt({ aud }) } });
    const several = { ...env, ACCESS_AUD: "old-hostname-aud, test-access-aud ,," };
    await expect(requireAccess(await req(["test-access-aud"]), several)).resolves.toEqual({ email: "owner@example.com" });
    await expect(requireAccess(await req(["old-hostname-aud"]), several)).resolves.toEqual({ email: "owner@example.com" });
    await expect(requireAccess(await req(["unrelated", "old-hostname-aud"]), several)).resolves.toBeTruthy();
    await expect(requireAccess(await req(["someone-else"]), several)).rejects.toThrow(/wrong audience/);
    // A token can't sneak in on the separator or on an empty entry.
    await expect(requireAccess(await req(["old-hostname-aud, test-access-aud"]), several)).rejects.toThrow(/wrong audience/);
    await expect(requireAccess(await req([""]), several)).rejects.toThrow(/wrong audience/);
    await expect(requireAccess(await req(["test-access-aud"]), { ...env, ACCESS_AUD: "" })).rejects.toThrow(/wrong audience/);
  });

  it("api with a tampered signature → 401", async () => {
    const jwt = await accessJwt();
    const [h, , s] = jwt.split(".");
    const forged = btoa(JSON.stringify({ aud: [env.ACCESS_AUD], iss: `https://${env.ACCESS_TEAM_DOMAIN}`, exp: 9e9 })).replace(/=+$/, "");
    const res = await exports.default.fetch(`${BASE}/api/rigs`, { headers: { "Cf-Access-Jwt-Assertion": `${h}.${forged}.${s}` } });
    expect(res.status).toBe(401);
  });

  it("api accepts the CF_Authorization cookie", async () => {
    const res = await exports.default.fetch(`${BASE}/api/rigs`, { headers: { Cookie: `a=b; CF_Authorization=${await accessJwt()}` } });
    expect(res.status).toBe(200);
  });

  it("internal with wrong token → 401", async () => {
    const res = await exports.default.fetch(`${BASE}/internal/rigs/r1/status`, { headers: { Authorization: "Bearer nope" } });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: "unauthorized" });
  });

  it("internal without a token → 401", async () => {
    expect((await exports.default.fetch(`${BASE}/internal/rigs/r1/status`)).status).toBe(401);
  });

  it("internal with the right token passes auth", async () => {
    expect((await internal("/internal/rigs/r1/status")).status).not.toBe(401);
  });

  it("verifyRigToken checks the role's token", async () => {
    const rig = await createRig();
    expect(await verifyRigToken(env, rig.rigId, "bridge", rig.bridgeToken)).toBe(true);
    expect(await verifyRigToken(env, rig.rigId, "phone", rig.phoneToken)).toBe(true);
    expect(await verifyRigToken(env, rig.rigId, "phone", rig.bridgeToken)).toBe(false);
    expect(await verifyRigToken(env, "no-such-rig", "bridge", rig.bridgeToken)).toBe(false);
  });
});
