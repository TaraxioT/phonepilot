// Lane C. Cloudflare Access (public /api/*), INTERNAL_TOKEN (/internal/*), bridge tokens (/ws/bridge) and phone tokens
// (/app/*, /ws/phone).
import { HubError } from "@phonepilot/contracts";
import { getPhoneByTokenHash, hubIdOf, type PhoneRow } from "./db.js";
import type { Env } from "./env.js";

type Jwk = JsonWebKey & { kid?: string };
interface JwtHeader { alg?: string; kid?: string }
interface AccessClaims { aud?: string | string[]; exp?: number; nbf?: number; iss?: string; email?: string; sub?: string; common_name?: string }

const enc = new TextEncoder();
const KEY_TTL_MS = 10 * 60 * 1000;
let keyCache: { domain: string; at: number; keys: Jwk[] } | null = null;
let testKeys: Jwk[] | null = null;

/** Tests inject the public half of their own key pair instead of fetching the team's certs. */
export function setAccessKeysForTesting(keys: Jwk[] | null): void {
  testKeys = keys;
}

async function accessKeys(env: Env, refresh = false): Promise<Jwk[]> {
  if (testKeys) return testKeys;
  const domain = env.ACCESS_TEAM_DOMAIN;
  if (!refresh && keyCache && keyCache.domain === domain && Date.now() - keyCache.at < KEY_TTL_MS) return keyCache.keys;
  const res = await fetch(`https://${domain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new HubError("internal", `access certs ${res.status}`);
  const { keys } = await res.json<{ keys: Jwk[] }>();
  keyCache = { domain, at: Date.now(), keys };
  return keys;
}

export function b64urlDecode(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function accessToken(req: Request): string | null {
  const header = req.headers.get("Cf-Access-Jwt-Assertion");
  if (header) return header;
  const cookie = req.headers.get("Cookie") ?? "";
  const m = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(cookie);
  return m ? m[1]! : null;
}

/** Validates the Access JWT (RS256, aud includes one of the comma-separated ACCESS_AUD tags, iss = team domain, not expired). Throws unauthorized. */
export async function requireAccess(req: Request, env: Env): Promise<{ email: string }> {
  const token = accessToken(req);
  if (!token) throw new HubError("unauthorized", "missing Access token");
  const parts = token.split(".");
  if (parts.length !== 3) throw new HubError("unauthorized", "malformed Access token");
  const [h, p, s] = parts as [string, string, string];
  let header: JwtHeader;
  let claims: AccessClaims;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(h)));
    claims = JSON.parse(new TextDecoder().decode(b64urlDecode(p)));
  } catch {
    throw new HubError("unauthorized", "malformed Access token");
  }
  if (header.alg !== "RS256") throw new HubError("unauthorized", "unexpected alg");

  let jwk = (await accessKeys(env)).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await accessKeys(env, true)).find((k) => k.kid === header.kid); // keys rotated
  if (!jwk) throw new HubError("unauthorized", "unknown signing key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(s), enc.encode(`${h}.${p}`));
  if (!ok) throw new HubError("unauthorized", "bad signature");

  const now = Math.floor(Date.now() / 1000);
  const auds = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
  const allowed = (env.ACCESS_AUD ?? "").split(",").map((a) => a.trim()).filter((a) => a.length > 0);
  if (!auds.some((a) => allowed.includes(a))) throw new HubError("unauthorized", "wrong audience");
  if (claims.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) throw new HubError("unauthorized", "wrong issuer");
  if (typeof claims.exp !== "number" || claims.exp < now) throw new HubError("unauthorized", "expired");
  if (typeof claims.nbf === "number" && claims.nbf > now + 60) throw new HubError("unauthorized", "not yet valid");
  return { email: claims.email ?? claims.common_name ?? claims.sub ?? "unknown" };
}

export function bearer(req: Request): string | null {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get("Authorization") ?? "");
  return m ? m[1]!.trim() : null;
}

/** Constant-time string comparison (hashes both sides so lengths never leak). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

/** Bearer INTERNAL_TOKEN. Throws unauthorized. */
export async function requireInternal(req: Request, env: Env): Promise<void> {
  const token = bearer(req);
  if (!token || !env.INTERNAL_TOKEN || !(await safeEqual(token, env.INTERNAL_TOKEN))) throw new HubError("unauthorized", "bad internal token");
}

export async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 32 random bytes, base64url. */
export function newToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** True when `token` is the Clicker's bridge token (role bridge), or (role phone) the token of a phone whose hub is `rigId`. */
export async function verifyRigToken(env: Env, rigId: string, role: "bridge" | "phone", token: string): Promise<boolean> {
  if (role === "phone") {
    const phone = await phoneForToken(env, token);
    return phone !== null && hubIdOf(phone) === rigId;
  }
  const row = await env.DB.prepare("SELECT bridge_token_hash AS h FROM rigs WHERE id = ?").bind(rigId).first<{ h: string }>();
  if (!row) return false;
  return safeEqual(await sha256Hex(token), row.h);
}

/**
 * The phone this token belongs to, or null (phones-first: a phone token identifies the PHONE, not a rig). Looked up by
 * its SHA-256 through the unique index phones_token; only hashes are stored, so the lookup compares hashes, never tokens.
 */
export async function phoneForToken(env: Env, token: string): Promise<PhoneRow | null> {
  if (!token) return null;
  return getPhoneByTokenHash(env.DB, await sha256Hex(token));
}

/** Bearer phone token → its phone; 401 (one message for a missing or unknown token). */
export async function requirePhone(req: Request, env: Env): Promise<PhoneRow> {
  const token = bearer(req);
  const phone = token ? await phoneForToken(env, token) : null;
  if (!phone) throw new HubError("unauthorized", "phone token required");
  return phone;
}
