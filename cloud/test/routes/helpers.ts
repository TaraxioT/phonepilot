// Lane C test helpers: Access JWTs signed by a test key pair, internal auth, rig creation.
import { env, exports } from "cloudflare:workers";
import { CreateRigResponse, type Platform } from "@phonepilot/contracts";
import { setAccessKeysForTesting } from "../../src/auth.js";

export const BASE = "https://phonepilot.test";
const enc = new TextEncoder();
const b64url = (b: Uint8Array | string) =>
  btoa(typeof b === "string" ? b : String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

let keyPair: CryptoKeyPair | null = null;
async function keys(): Promise<CryptoKeyPair> {
  if (keyPair) return keyPair;
  keyPair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey;
  setAccessKeysForTesting([{ ...pub, kid: "test-kid" }]);
  return keyPair;
}

export async function accessJwt(claims: Record<string, unknown> = {}): Promise<string> {
  const { privateKey } = await keys();
  const now = Math.floor(Date.now() / 1000);
  const h = b64url(JSON.stringify({ alg: "RS256", kid: "test-kid", typ: "JWT" }));
  const p = b64url(JSON.stringify({ aud: [env.ACCESS_AUD], iss: `https://${env.ACCESS_TEAM_DOMAIN}`, email: "owner@example.com",
    iat: now, exp: now + 600, ...claims }));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, enc.encode(`${h}.${p}`)));
  return `${h}.${p}.${b64url(sig)}`;
}

export async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Cf-Access-Jwt-Assertion", await accessJwt());
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return exports.default.fetch(`${BASE}${path}`, { ...init, headers });
}

export async function internal(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${env.INTERNAL_TOKEN}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return exports.default.fetch(`${BASE}${path}`, { ...init, headers });
}

export async function createRig(platform: Platform = "ios", name = "test rig"): Promise<CreateRigResponse> {
  const res = await api("/api/rigs", { method: "POST", body: JSON.stringify({ name, platform }) });
  if (res.status !== 201) throw new Error(`createRig ${res.status} ${await res.text()}`);
  return CreateRigResponse.parse(await res.json());
}
