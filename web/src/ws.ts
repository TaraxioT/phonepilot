// UI sockets: WS /api/phones/:phoneId/ws is the phone's hub's UI socket. It pushes UiMessage JSON
// ({t:"status",status} | {t:"event",event}); "pong" is plain text. One shared connection per phone, ref-counted.
// Reconnects with backoff when it drops, at once when the hub closes it with HUB_CLOSE.moved (4005: the phone changed
// hub, the same URL now lands on the new one), and never after HUB_CLOSE.removed (4004: the phone was removed).
import { HUB_CLOSE, type RigStatus, type StoredRunEvent, UiMessage } from "@esp-auto/contracts";

const PING_MS = 20_000;
const MAX_BACKOFF_MS = 15_000;

export function phoneSocketUrl(phoneId: string, loc: Location = window.location): string {
  const proto = loc.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${loc.host}/api/phones/${encodeURIComponent(phoneId)}/ws`;
}

/** Parses one socket message; anything that isn't a UiMessage (e.g. "pong") is ignored. */
export function parseSocketMessage(data: unknown): UiMessage | null {
  if (typeof data !== "string" || !data.startsWith("{")) return null;
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return null;
  }
  const msg = UiMessage.safeParse(json);
  return msg.success ? msg.data : null;
}

export type SocketHandlers = {
  status: (phoneId: string, status: RigStatus) => void;
  event: (phoneId: string, event: StoredRunEvent) => void;
  /** Every close, with its code; `reconnecting` says whether the channel will open again. */
  closed: (phoneId: string, code: number, reconnecting: boolean) => void;
  connected: (phoneId: string, connected: boolean) => void;
};

/** Backoff for the n-th retry in a row (n from 0): 500 ms doubling to 15 s. 4005 skips it. */
export const reconnectDelay = (code: number, retry: number) =>
  code === HUB_CLOSE.moved ? 0 : Math.min(MAX_BACKOFF_MS, 500 * 2 ** retry);

class PhoneChannel {
  private refs = 0;
  private socket: WebSocket | null = null;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  connected = false;
  constructor(readonly phoneId: string, private readonly on: () => SocketHandlers | null) {}

  retain() {
    if (this.refs++ === 0) this.open();
  }
  release() {
    if (--this.refs === 0) this.close();
  }

  private setConnected(v: boolean) {
    this.connected = v;
    this.on()?.connected(this.phoneId, v);
  }

  private open() {
    if (typeof WebSocket === "undefined") return;
    const ws = new WebSocket(phoneSocketUrl(this.phoneId));
    this.socket = ws;
    ws.addEventListener("open", () => {
      if (this.socket !== ws) return;
      this.retry = 0;
      this.setConnected(true);
      this.pingTimer = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), PING_MS);
    });
    ws.addEventListener("message", (m) => {
      if (this.socket !== ws) return;
      const msg = parseSocketMessage(m.data);
      if (!msg) return;
      if (msg.t === "status") this.on()?.status(this.phoneId, msg.status);
      else this.on()?.event(this.phoneId, msg.event);
    });
    ws.addEventListener("close", (e) => {
      if (this.socket !== ws) return;
      this.clearPing();
      this.socket = null;
      this.setConnected(false);
      const reconnecting = this.refs > 0 && e.code !== HUB_CLOSE.removed;
      this.on()?.closed(this.phoneId, e.code, reconnecting);
      if (!reconnecting) return;
      const delay = reconnectDelay(e.code, this.retry);
      this.retry = e.code === HUB_CLOSE.moved ? 0 : this.retry + 1;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (this.refs > 0) this.open();
      }, delay);
    });
  }

  private clearPing() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private close() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.clearPing();
    const ws = this.socket;
    this.socket = null;
    ws?.close();
    this.connected = false;
  }
}

let handlers: SocketHandlers | null = null;
const channels = new Map<string, PhoneChannel>();

/** The live layer (live.ts) installs the one set of handlers every channel reports to. */
export function setSocketHandlers(h: SocketHandlers | null) {
  handlers = h;
}

export function phoneChannel(phoneId: string): PhoneChannel {
  let c = channels.get(phoneId);
  if (!c) channels.set(phoneId, (c = new PhoneChannel(phoneId, () => handlers)));
  return c;
}

/** Test helper: forget every channel (sockets must already be released). */
export function resetPhoneChannels() {
  channels.clear();
  handlers = null;
}
