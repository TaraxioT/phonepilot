import { env, exports } from "cloudflare:workers";
import { CreateRigResponse, hubErrorCode } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { hubFor } from "../../src/hub/client.js";
import { type Env, withJsonErrors } from "../../src/env.js";
import { AASA_PATH, appleAppSiteAssociation, appleAppSiteAssociationBody, ASSETLINKS_PATH, assetLinks } from "../../src/routes/wellKnown.js";
import { openPhone, sleep } from "../hub/sockets.js";
import { api, BASE, createRig } from "./helpers.js";

async function addPhone(init: RequestInit = { method: "POST" }): Promise<CreateRigResponse> {
  const res = await api("/api/rigs", init);
  expect(res.status, await res.clone().text()).toBe(201);
  return CreateRigResponse.parse(await res.json());
}

const rigRow = (id: string) => env.DB.prepare("SELECT name, platform FROM rigs WHERE id = ?").bind(id).first<{ name: string; platform: string }>();

describe("one-click Add phone (POST /api/rigs)", () => {
  it("an empty body creates an android rig named Phone N (N = rigs + 1)", async () => {
    const before = (await env.DB.prepare("SELECT COUNT(*) AS n FROM rigs").first<{ n: number }>())!.n;
    const rig = await addPhone();
    expect(await rigRow(rig.rigId)).toEqual({ name: `Phone ${before + 1}`, platform: "android" });
  });

  it("{} and partial bodies work too; given fields are kept", async () => {
    const a = await addPhone({ method: "POST", body: "{}" });
    expect((await rigRow(a.rigId))!.platform).toBe("android");
    const b = await addPhone({ method: "POST", body: JSON.stringify({ platform: "ios" }) });
    expect(await rigRow(b.rigId)).toMatchObject({ platform: "ios", name: expect.stringMatching(/^Phone \d+$/) });
    const c = await addPhone({ method: "POST", body: JSON.stringify({ name: "Work Pixel" }) });
    expect(await rigRow(c.rigId)).toEqual({ name: "Work Pixel", platform: "android" });
  });

  it("the default name skips names already taken", async () => {
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM rigs").first<{ n: number }>())!.n;
    await createRig("android", `Phone ${n + 2}`); // now n + 1 rigs, so the next default would be Phone n + 2: taken
    const rig = await addPhone();
    expect((await rigRow(rig.rigId))!.name).toBe(`Phone ${n + 3}`);
  });

  it("bad JSON or a bad field → 400", async () => {
    expect((await api("/api/rigs", { method: "POST", body: "{nope" })).status).toBe(400);
    expect((await api("/api/rigs", { method: "POST", body: JSON.stringify({ name: "" }) })).status).toBe(400);
  });

  it("returns pairingLink = <origin>/pair#r=<rigId>&t=<phoneToken>, and keeps phonePairingUri", async () => {
    const rig = await addPhone();
    expect(rig.pairingLink).toBe(`${BASE}/pair#r=${encodeURIComponent(rig.rigId)}&t=${encodeURIComponent(rig.phoneToken)}`);
    const frag = new URLSearchParams(new URL(rig.pairingLink).hash.slice(1));
    expect(frag.get("r")).toBe(rig.rigId);
    expect(frag.get("t")).toBe(rig.phoneToken);
    expect(new URL(rig.pairingLink).search).toBe("");
    expect(rig.phonePairingUri).toMatch(/^phonebridge:\/\/pair\?u=/);
  });
});

describe("platform from the phone's hello", () => {
  async function waitFor(fn: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 100; i++) { if (await fn()) return; await sleep(10); }
    throw new Error("condition never held");
  }

  it("an iPhone pairing with a default (android) rig corrects D1 and the hub's cached platform", async () => {
    const rig = await addPhone();
    const hub = hubFor(env, rig.rigId);
    await openPhone(rig.rigId, rig.phoneToken, "ios");
    await waitFor(async () => (await rigRow(rig.rigId))!.platform === "ios");
    // The cached platform drives Android-only checks: clipboard is now refused as iOS.
    let err: unknown = null;
    try { await hub.setClipboard("hi"); } catch (e) { err = e; }
    expect(hubErrorCode(err)).toBe("unsupported_on_platform");
    const list = (await (await api("/api/rigs")).json()) as { rigs: { id: string; platform: string }[] };
    expect(list.rigs.find((r) => r.id === rig.rigId)!.platform).toBe("ios");
  });

  it("a matching hello leaves the rig alone; a later different hello flips it back", async () => {
    const rig = await createRig("android");
    const hub = hubFor(env, rig.rigId);
    const p1 = await openPhone(rig.rigId, rig.phoneToken, "android");
    await waitFor(async () => (await hub.status()).phone.platform === "android");
    expect((await rigRow(rig.rigId))!.platform).toBe("android");
    p1.ws.close(1000, "bye");
    await openPhone(rig.rigId, rig.phoneToken, "ios");
    await waitFor(async () => (await rigRow(rig.rigId))!.platform === "ios");
  });
});

const ctx = {} as ExecutionContext;
const wellKnown = (handler: (req: Request, e: Env) => Response, path: string, vars: Partial<Env>, method = "GET") =>
  withJsonErrors(async (req, e) => handler(req, e))(new Request(`${BASE}${path}`, { method }), { ...env, ...vars }, ctx);

describe("/.well-known/apple-app-site-association", () => {
  it("is served by the Worker as application/json without Access, from APPLE_APP_IDS", async () => {
    const res = await exports.default.fetch(`${BASE}/.well-known/apple-app-site-association`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    // vitest.config.ts: "ABCDE12345.…, ,FGHIJ67890.…" → trimmed, the empty entry dropped.
    expect(await res.json()).toEqual({ applinks: { details: [{
      appIDs: ["ABCDE12345.dev.phonepilot.example.phonebridge", "FGHIJ67890.dev.phonepilot.example.phonebridge"],
      components: [{ "/": "/pair*" }],
    }] } });
  });

  it("HEAD works; other methods → 405", async () => {
    const head = await exports.default.fetch(`${BASE}/.well-known/apple-app-site-association`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toMatch(/^application\/json/);
    expect((await exports.default.fetch(`${BASE}/.well-known/apple-app-site-association`, { method: "POST" })).status).toBe(405);
  });

  it.each(["", " , "])("APPLE_APP_IDS %j → 404 not_found", async (ids) => {
    const res = await wellKnown(appleAppSiteAssociation, AASA_PATH, { APPLE_APP_IDS: ids });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: "not_found" });
  });

  it("builds the body from one app ID", () => {
    expect(appleAppSiteAssociationBody({ APPLE_APP_IDS: " T1.a.b ", ANDROID_PACKAGE: "", ANDROID_CERT_SHA256: "" }))
      .toEqual({ applinks: { details: [{ appIDs: ["T1.a.b"], components: [{ "/": "/pair*" }] }] } });
  });
});

describe("/.well-known/assetlinks.json", () => {
  it("is served by the Worker as application/json without Access, from ANDROID_PACKAGE + ANDROID_CERT_SHA256", async () => {
    const res = await exports.default.fetch(`${BASE}/.well-known/assetlinks.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await res.json()).toEqual([{
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: "dev.phonepilot.app",
        sha256_cert_fingerprints: [
          "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99",
          "11:22:33:44:55:66:77:88:99:00:AA:BB:CC:DD:EE:FF:11:22:33:44:55:66:77:88:99:00:AA:BB:CC:DD:EE:FF",
        ],
      },
    }]);
  });

  it("HEAD works; other methods → 405", async () => {
    expect((await exports.default.fetch(`${BASE}/.well-known/assetlinks.json`, { method: "HEAD" })).status).toBe(200);
    expect((await exports.default.fetch(`${BASE}/.well-known/assetlinks.json`, { method: "PUT" })).status).toBe(405);
  });

  it.each([
    ["no package", { ANDROID_PACKAGE: "" }],
    ["no fingerprints", { ANDROID_CERT_SHA256: "" }],
    ["blank fingerprints", { ANDROID_CERT_SHA256: " ,, " }],
    ["neither", { ANDROID_PACKAGE: " ", ANDROID_CERT_SHA256: "" }],
  ])("%s → 404 not_found", async (_, vars) => {
    const res = await wellKnown(assetLinks, ASSETLINKS_PATH, vars);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: "not_found" });
  });
});
