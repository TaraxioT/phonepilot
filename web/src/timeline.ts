// Pure helpers that turn a run's StoredRunEvents into what the timeline shows.
import type { Action, DeviceCommand, RunEvent, StoredRunEvent } from "@esp-auto/contracts";
import type { Marker } from "./components/FrameWithMarker";

export type TimelineItem = { stored: StoredRunEvent; marker: Marker | null };

/** Events for one run, deduped by seq and sorted by seq. */
export function mergeRunEvents(...lists: StoredRunEvent[][]): StoredRunEvent[] {
  const bySeq = new Map<number, StoredRunEvent>();
  for (const list of lists) for (const e of list) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function markerOf(e: RunEvent): Marker | null {
  const p: Action | DeviceCommand | null = e.type === "action" ? e.action : e.type === "command" ? e.cmd : null;
  if (!p) return null;
  if (p.op === "tap" || p.op === "long_press") return { kind: p.op, x: p.x, y: p.y };
  if (p.op === "swipe") return { kind: "swipe", x: p.x1, y: p.y1, x2: p.x2, y2: p.y2 };
  return null;
}

/**
 * Each frame gets a marker for the last pointer action (or device command) since the previous frame:
 * the screen it shows is what that touch produced.
 */
export function buildTimeline(events: StoredRunEvent[]): TimelineItem[] {
  let pending: Marker | null = null;
  let pendingFromAction = false;
  return events.map((stored) => {
    const e = stored.event;
    if (e.type === "frame") {
      const item = { stored, marker: pending };
      pending = null;
      pendingFromAction = false;
      return item;
    }
    const m = markerOf(e);
    // An action's own coordinates win over the device commands it expands into.
    if (m && (e.type === "action" || !pendingFromAction)) {
      pending = m;
      pendingFromAction = e.type === "action";
    }
    return { stored, marker: null };
  });
}

const n = (v: number) => String(Math.round(v * 1000) / 1000);

export function describeAction(a: Action): string {
  switch (a.op) {
    case "tap": return `Tap at ${n(a.x)}, ${n(a.y)}`;
    case "long_press": return `Long press at ${n(a.x)}, ${n(a.y)} for ${a.holdMs} ms`;
    case "swipe": return `Swipe ${n(a.x1)}, ${n(a.y1)} → ${n(a.x2)}, ${n(a.y2)}`;
    case "tap_text": return `Tap “${a.text}”${a.occurrence > 1 ? ` (#${a.occurrence})` : ""}`;
    case "type": return `Type “${a.text.length > 80 ? `${a.text.slice(0, 80)}…` : a.text}”`;
    case "key": return `Press ${[...a.mods, a.key].join("+")}`;
    case "system": return `System: ${a.action.replace("_", " ")}`;
    case "run_shortcut": return `Run shortcut “${a.name}”`;
    case "open_app": return `Open ${a.name}`;
    case "expect": return `Expect ${a.absent ? "no " : ""}“${a.text}” within ${a.timeoutMs / 1000}s`;
    case "wait": return `Wait ${a.ms} ms`;
    case "screenshot": return "Save a screenshot to the gallery";
  }
}

export function describeCommand(c: DeviceCommand): string {
  switch (c.op) {
    case "tap": return `tap ${n(c.x)},${n(c.y)} hold ${c.holdMs}`;
    case "long_press": return `long_press ${n(c.x)},${n(c.y)} hold ${c.holdMs}`;
    case "swipe": return `swipe ${n(c.x1)},${n(c.y1)}→${n(c.x2)},${n(c.y2)} ${c.durationMs}ms`;
    case "type": return `type ${JSON.stringify(c.text.length > 40 ? `${c.text.slice(0, 40)}…` : c.text)}`;
    case "key": return `key ${[...c.mods, c.key].join("+")}`;
    case "consumer": return `consumer ${c.usage}`;
    case "set_mode": return `set_mode ${c.mode}`;
    default: return c.op;
  }
}
