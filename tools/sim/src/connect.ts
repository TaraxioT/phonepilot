import { WebSocket } from "ws";

/** `url` may be a bare origin (ws://host, wss://host, https://host) or a full /ws/... URL. */
export function wsUrl(url: string, role: "bridge" | "phone", rig: string): string {
  const u = new URL(url.replace(/^http/, "ws"));
  if (!u.pathname.startsWith("/ws/")) {
    u.pathname = `/ws/${role}`;
    u.search = `?rig=${encodeURIComponent(rig)}`;
  }
  return u.toString();
}

export function connect(url: string, role: "bridge" | "phone", rig: string, token: string): Promise<WebSocket> {
  const ws = new WebSocket(wsUrl(url, role, rig), { headers: { Authorization: `Bearer ${token}` } });
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function isMain(metaUrl: string): boolean {
  const entry = process.argv[1];
  return !!entry && new URL(metaUrl).pathname === new URL(`file://${entry}`).pathname;
}
