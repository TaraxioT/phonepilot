// Phones-first test helpers: phones, Clickers, phone-token requests, sockets by phone.
import { env, exports } from "cloudflare:workers";
import { CreatePhoneResponse, type Platform, PhoneSummary } from "@phonepilot/contracts";
import { expect } from "vitest";
import { newToken, sha256Hex } from "../../src/auth.js";
import { insertClicker, newId } from "../../src/db.js";
import { openPhone, openSocket, sleep, type TestSocket } from "../hub/sockets.js";
import { accessJwt, api, BASE } from "../routes/helpers.js";

export async function waitFor(cond: () => Promise<boolean> | boolean, timeoutMs = 2000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("condition not met");
    await sleep(10);
  }
}

export async function rejection(p: Promise<unknown>): Promise<unknown> {
  try { await p; } catch (e) { return e; }
  throw new Error("expected a rejection");
}

/** POST /api/phones: a phone with no Clicker. */
export async function addPhone(name?: string): Promise<CreatePhoneResponse> {
  const res = await api("/api/phones", { method: "POST", body: name ? JSON.stringify({ name }) : undefined });
  if (res.status !== 201) throw new Error(`addPhone ${res.status} ${await res.text()}`);
  return CreatePhoneResponse.parse(await res.json());
}

/** A Clicker (rigs row) with no phone yet, and its bridge token. */
export async function addClicker(platform: Platform = "android"): Promise<{ clickerId: string; bridgeToken: string }> {
  const clickerId = newId();
  const bridgeToken = newToken();
  await insertClicker(env.DB, { id: clickerId, platform, bridgeTokenHash: await sha256Hex(bridgeToken), createdAt: Date.now(), activePhoneId: null });
  return { clickerId, bridgeToken };
}

/** A phone-token request to /app/*. */
export function app(path: string, token: string | null, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token !== null) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return exports.default.fetch(`${BASE}${path}`, { ...init, headers });
}

export const appPost = (path: string, token: string, data?: unknown) =>
  app(path, token, { method: "POST", body: data === undefined ? undefined : JSON.stringify(data) });
export const apiPost = (path: string, data?: unknown) =>
  api(path, { method: "POST", body: data === undefined ? undefined : JSON.stringify(data) });

/** The phone's socket (/ws/phone, token only) with a hello for `platform`. */
export function phoneSocket(token: string, platform: Platform = "android", caps: Record<string, boolean> = {}): Promise<TestSocket> {
  return openPhone("ignored", token, platform, caps);
}

/** The website's UI socket for one phone (/api/phones/:id/ws). */
export async function phoneUi(phoneId: string): Promise<TestSocket> {
  return openSocket(`/api/phones/${phoneId}/ws`, { "Cf-Access-Jwt-Assertion": await accessJwt() });
}

export async function summary(phoneId: string): Promise<PhoneSummary> {
  const res = await api(`/api/phones/${phoneId}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return PhoneSummary.parse(await res.json());
}

/** Attach from the computer; returns the PhoneSummary. */
export async function attach(phoneId: string, clickerId: string): Promise<PhoneSummary> {
  const res = await apiPost(`/api/phones/${phoneId}/attach`, { clickerId });
  expect(res.status, await res.clone().text()).toBe(200);
  return PhoneSummary.parse(await res.json());
}

/**
 * A phone attached to `clickerId` (or none) whose socket is open on its hub and said hello as `platform`, so its
 * platform is known there. The socket stays open.
 */
export async function linkedPhone(clickerId: string | null, platform: Platform, name?: string): Promise<CreatePhoneResponse & { socket: TestSocket }> {
  const p = await addPhone(name);
  if (clickerId) await attach(p.phoneId, clickerId);
  const socket = await phoneSocket(p.phoneToken, platform);
  await waitFor(async () => {
    const s = await summary(p.phoneId);
    return s.platform === platform && s.online;
  });
  return { ...p, socket };
}

export const isCmd = (op: string) => (m: Record<string, unknown>) => m.t === "cmd" && (m.cmd as { op: string }).op === op;
