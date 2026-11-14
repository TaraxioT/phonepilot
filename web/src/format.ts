import type { Platform, RigStatus } from "@esp-auto/contracts";

export function formatAgo(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export type RigPhone = NonNullable<RigStatus["phones"]>[number];

/** The phone the board is driving now (RigStatus.phones), if the hub lists phones. */
export const activePhone = (s: RigStatus): RigPhone | undefined => s.phones?.find((p) => p.active);

/** A board has connected to this rig at least once (online now, or seen before). Strays never had one. */
export const boardEverConnected = (s: RigStatus): boolean => s.bridge.online || s.bridge.lastSeen !== null;

/** The rig's name, plus the active phone's when it differs: "iQ11 · iPhone 16 Pro". */
export function rigLabel(name: string, s: RigStatus): string {
  const a = activePhone(s);
  return a && a.name !== name ? `${name} · ${a.name}` : name;
}

/** The platform the board is working in now: the active phone's, else what the phone reported, else the rig's own. */
export const activePlatform = (fallback: Platform, s: RigStatus): Platform => activePhone(s)?.platform ?? s.phone.platform ?? fallback;
