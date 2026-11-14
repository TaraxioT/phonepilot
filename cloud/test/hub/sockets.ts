// Lane C test helpers: WebSocket clients for bridge, phone and UI sockets, talking to the real Worker.
import { exports } from "cloudflare:workers";
import { accessJwt, BASE } from "../routes/helpers.js";

export interface TestSocket {
  ws: WebSocket;
  messages: unknown[];
  closed: Promise<{ code: number; reason: string }>;
  send(msg: unknown): void;
  /** Resolves with the first message (already received or future) matching `pred` that hasn't been taken yet. */
  next<T = Record<string, unknown>>(pred?: (m: Record<string, unknown>) => boolean, timeoutMs?: number): Promise<T>;
  /** Messages matching `pred` received so far. */
  all<T = Record<string, unknown>>(pred?: (m: Record<string, unknown>) => boolean): T[];
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function openSocket(path: string, headers: Record<string, string>): Promise<TestSocket> {
  return socketFrom(await exports.default.fetch(`${BASE}${path}`, { headers: { Upgrade: "websocket", ...headers } }), path);
}

/** Wraps the client end of a 101 upgrade response (from the Worker or straight from a DO stub). */
export async function socketFrom(res: Response, what = "socket"): Promise<TestSocket> {
  if (res.status !== 101 || !res.webSocket) throw new Error(`upgrade ${what} → ${res.status} ${await res.text()}`);
  const ws = res.webSocket;
  ws.accept();
  const messages: unknown[] = [];
  const taken = new Set<number>();
  const waiters: (() => void)[] = [];
  ws.addEventListener("message", (e) => {
    const data = typeof e.data === "string" ? e.data : "";
    let m: unknown = data;
    try { m = JSON.parse(data); } catch { /* text */ }
    messages.push(m);
    for (const w of waiters.splice(0)) w();
  });
  const closed = new Promise<{ code: number; reason: string }>((r) => ws.addEventListener("close", (e) => r({ code: e.code, reason: e.reason })));
  const isObj = (m: unknown): m is Record<string, unknown> => typeof m === "object" && m !== null;
  const find = (pred: (m: Record<string, unknown>) => boolean) => messages.findIndex((m, i) => !taken.has(i) && isObj(m) && pred(m));
  return {
    ws, messages, closed,
    send: (msg) => ws.send(typeof msg === "string" ? msg : JSON.stringify(msg)),
    all: <T>(pred = (_: Record<string, unknown>) => true) => messages.filter((m) => isObj(m) && pred(m)) as T[],
    next: <T>(pred = (_: Record<string, unknown>) => true, timeoutMs = 3000) => new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no matching message within ${timeoutMs} ms; got ${JSON.stringify(messages)}`)), timeoutMs);
      const check = () => {
        const i = find(pred);
        if (i >= 0) { taken.add(i); clearTimeout(timer); resolve(messages[i] as T); return; }
        waiters.push(check);
      };
      check();
    }),
  };
}

export const bridgeHello = (rigId: string, over: Record<string, unknown> = {}) =>
  ({ t: "hello", role: "bridge", fw: "1.2.3", rigId, mac: "AA:BB:CC:DD:EE:FF", mode: "abs_mouse", bleConnected: true, freeHeap: 150000, ...over });

/** `hello`: false sends none; an object overrides hello fields (e.g. { mode: "touch" } for an android rig's board). */
export async function openBridge(rigId: string, token: string, hello: boolean | Record<string, unknown> = true): Promise<TestSocket> {
  const s = await openSocket(`/ws/bridge?rig=${rigId}`, { Authorization: `Bearer ${token}` });
  if (hello) s.send(bridgeHello(rigId, hello === true ? {} : hello));
  return s;
}

/** `caps` adds to the hello's caps (e.g. { events: true, saveImage: true } for the Android app with its accessibility service). */
export async function openPhone(rigId: string, token: string, platform: "ios" | "android" = "ios",
  caps: Record<string, boolean> = {}): Promise<TestSocket> {
  const s = await openSocket(`/ws/phone?rig=${rigId}`, { Authorization: `Bearer ${token}` });
  s.send({ t: "hello", role: "phone", platform, appVer: "1.0", osVer: platform === "ios" ? "27.0.1" : "16", screen: { w: 1206, h: 2622 },
    caps: { ocr: true, a11y: false, findPointer: false, clipboard: platform === "android", ...caps } });
  return s;
}

export async function openUi(rigId: string): Promise<TestSocket> {
  return openSocket(`/api/rigs/${rigId}/ws`, { "Cf-Access-Jwt-Assertion": await accessJwt() });
}

/** Acks every command the bridge receives (ok unless `err` returns an AckError). */
export function autoAck(bridge: TestSocket, err?: (cmd: Record<string, unknown>) => string | undefined): void {
  bridge.ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data)) as { t: string; id: string; cmd: Record<string, unknown> };
    if (m.t !== "cmd") return;
    const code = err?.(m.cmd);
    bridge.send(code ? { t: "ack", id: m.id, ok: false, err: code, durMs: 1 } : { t: "ack", id: m.id, ok: true, durMs: 1 });
  });
}
