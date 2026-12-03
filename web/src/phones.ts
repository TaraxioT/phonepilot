// The phone model the computer shows: PhoneSummary from GET /api/phones, kept live by the hub status (RigStatus) each
// phone's UI socket pushes. `summarize` is the cloud's own mapping (cloud/src/phones/service.ts summarize), so a pushed
// status and a fresh GET agree field for field.
import { type BringUpStep, clickerFeatures, type PhoneSummary, type RigStatus, type SetupProgress, type SetupStep } from "@phonepilot/contracts";

/** The firmware that adds same-kind switching and in-app iPhone attach (cloud UPDATE_TO). */
export const UPDATE_TO = "0.3.0";

/** What the cloud keeps per phone (its D1 row), as far as the computer needs it. */
export type PhoneRow = {
  id: string; name: string; platform: PhoneSummary["platform"]; createdAt: number; lastSeen: number | null;
  clickerId: string | null; attachState: "pending" | "attached" | null; setup: SetupProgress;
};

/** "Phonepilot Keyboard" (cloud clickerDisplayName without a name or MAC). */
const FALLBACK_CLICKER_NAME = "Phonepilot Keyboard";

const maxOf = (a: number | null | undefined, b: number | null | undefined): number | null =>
  a == null ? (b ?? null) : b == null ? a : Math.max(a, b);

/** One phone from its row, its hub's live status and its newest task. */
export function summarize(p: PhoneRow, st: RigStatus | null, lastActivity: PhoneSummary["lastActivity"]): PhoneSummary {
  const entry = st?.phones?.find((x) => x.id === p.id);
  const served = st?.phones?.find((x) => x.active) ?? null;
  let clicker: PhoneSummary["clicker"];
  if (!p.clickerId) {
    clicker = { state: "none", online: false, connected: false };
  } else {
    const fw = st?.clicker?.fw;
    const features = st?.clicker?.features ?? clickerFeatures(fw);
    const state = p.attachState === "pending" ? "pending" : served?.id === p.id ? "here" : "elsewhere";
    const sameKindElsewhere = !!served && served.id !== p.id && served.platform === p.platform;
    const needsUpdate = !features.selectPhone && (sameKindElsewhere || (p.platform === "ios" && p.attachState === "pending"));
    clicker = { state, id: p.clickerId, name: st?.clicker?.name ?? FALLBACK_CLICKER_NAME, online: st?.bridge.online ?? false,
      connected: entry?.clickerConnected ?? false, features,
      ...(state === "elsewhere" ? { onPhone: served ? { id: served.id, name: served.name } : null } : {}),
      ...(fw !== undefined ? { fw } : {}), ...(needsUpdate ? { updateTo: UPDATE_TO } : {}) };
  }
  return {
    id: p.id, name: p.name, platform: p.platform, createdAt: p.createdAt, online: entry?.online ?? false,
    lastSeen: maxOf(entry?.lastSeen, p.lastSeen), hubId: st?.rigId ?? (p.clickerId ?? `phone:${p.id}`), setup: p.setup,
    onboarding: p.setup.ready?.state !== "done" && !p.clickerId, clicker,
    activeRunId: st && p.clickerId && served?.id === p.id ? st.activeRunId : null, paused: st?.paused ?? false,
    lastActivity,
    // unattended: the phone's own screen report, what its Clicker can do for it, and a bring-up under way for it.
    screen: entry?.screen ?? "unknown",
    unlock: { supported: !!p.clickerId && clicker.features?.unlock === true, saved: entry?.passcode ?? false },
    autoShare: p.platform === "android" ? "not_needed" : entry?.shareLearned ? "ready" : "needs_learning",
    bringUp: st?.bringUp && st.bringUp.phoneId === p.id ? st.bringUp : null,
    // iPhone hands: whether the hub switches AssistiveTouch itself, and where it last left it.
    hands: p.platform === "ios" ? { auto: entry?.handsAuto ?? false, state: entry?.hands ?? "unknown" } : null,
  };
}

/**
 * A pushed hub status applied to one phone. Returns the phone unchanged when the status doesn't list it (it left that
 * hub: the socket closes with 4005 and the list is refetched).
 */
export function applyStatus(phone: PhoneSummary, st: RigStatus): PhoneSummary {
  const entry = st.phones?.find((x) => x.id === phone.id);
  if (!entry) return phone;
  const clickerId = st.clicker?.id ?? null;
  const row: PhoneRow = {
    id: phone.id, name: entry.name, platform: entry.platform, createdAt: phone.createdAt, lastSeen: phone.lastSeen,
    clickerId, attachState: clickerId ? (entry.attach ?? "attached") : null, setup: entry.setup ?? phone.setup,
  };
  return summarize(row, st, phone.lastActivity);
}

// ── What the sidebar, header and composer say ─────────────────────────────────────────────────────────────────────
export type DotState = "offline" | "ready" | "working" | "attaching" | "connecting" | "switching" | "needsYou" | "error";

export const DOT_LABEL: Record<DotState, string> = {
  offline: "Offline", ready: "Ready", working: "AI is working…", attaching: "Attaching the Phonepilot Keyboard", connecting: "Connecting",
  switching: "Switching phone", needsYou: "Needs you", error: "Something went wrong",
};

/** The live status dot, which follows the Clicker's light (design/system.md § Status dot). */
export function dotState(p: PhoneSummary): DotState {
  if (p.activeRunId) return "working";
  if (!p.online) return "offline";
  if (p.clicker.state === "pending") return "attaching";
  if (p.clicker.state === "here" && !p.clicker.online) return "error";
  return "ready";
}

export function clockTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** "Clicker on iQOO", "No Clicker", "Clicker F429" … */
export function clickerLine(p: PhoneSummary): string {
  switch (p.clicker.state) {
    case "none": return "No Phonepilot Keyboard";
    case "pending": return "Finish attaching on the phone";
    case "elsewhere": return `Phonepilot Keyboard on ${p.clicker.onPhone?.name ?? "another phone"}`;
    case "here": return p.clicker.online ? (p.clicker.name ?? "Phonepilot Keyboard") : "Phonepilot Keyboard offline";
  }
}

/** A bring-up step in plain words: "Waking iQOO…", "Unlocking…" (the live screen's overlay, the header). */
export function bringUpWords(step: BringUpStep, name: string): string {
  switch (step) {
    case "waking": return `Waking ${name}…`;
    case "unlocking": return "Unlocking…";
    case "opening_app": return "Opening Phonepilot…";
    case "starting_share": return "Starting screen sharing…";
    case "checking": return "Checking the screen…";
  }
}

/** "Asleep" / "Locked" when the phone says so; null when its screen is on or unknown. */
export function screenWord(p: PhoneSummary): string | null {
  if (!p.online) return null;
  return p.screen === "off" ? "Asleep" : p.screen === "locked" ? "Locked" : null;
}

/**
 * The sidebar row's line: working → waking → offline → error → asleep / locked → the last task → the Clicker line
 * (system.md § Phone row).
 */
export function rowLine(p: PhoneSummary): { text: string; tone: "working" | "danger" | "muted" } {
  if (p.activeRunId) return { text: "AI is working…", tone: "working" };
  if (p.bringUp) return { text: "Waking…", tone: "working" };
  if (!p.online && p.lastSeen !== null && p.clicker.state !== "none") return { text: `Offline · seen ${clockTime(p.lastSeen)}`, tone: "muted" };
  if (p.clicker.state === "here" && !p.clicker.online) return { text: "Phonepilot Keyboard offline", tone: "danger" };
  const asleep = screenWord(p);
  if (asleep && p.clicker.state === "here") return { text: asleep, tone: "muted" };
  if (p.lastActivity && p.clicker.state === "here") return { text: p.lastActivity.text, tone: "muted" };
  if (p.clicker.state === "none" && !p.setup.linked) return { text: "Waiting for the phone to scan the code", tone: "muted" };
  return { text: clickerLine(p), tone: "muted" };
}

/** The header's status line: "Ready · Clicker F429". */
export function headerLine(p: PhoneSummary): string {
  const dot = dotState(p);
  if (p.bringUp && dot !== "working") return `${bringUpWords(p.bringUp.step, p.name)} · ${clickerLine(p)}`;
  if (dot === "offline") return p.lastSeen ? `Offline · seen ${clockTime(p.lastSeen)}` : "Offline";
  const asleep = dot === "ready" ? screenWord(p) : null;
  return `${asleep ?? DOT_LABEL[dot]} · ${clickerLine(p)}`;
}

/** What to do on the phone to finish attaching (the one Bluetooth step only the phone can do). */
export const finishOnPhone = (platform: PhoneSummary["platform"]): string => platform === "ios"
  ? "Finish on the iPhone: Settings → Bluetooth, then tap the Phonepilot Keyboard (listed as Phonepilot Keyboard…, or Tappet Keyboard… or Clicker-… if it isn't updated yet)."
  : "Finish on the phone: tap Pair.";

export const platformName = (p: Pick<PhoneSummary, "platform">) => (p.platform === "ios" ? "iPhone" : "Android");

// ── Setup steps (same words as the phone apps, system.md § Setup step list) ───────────────────────────────────────
export const SETUP_STEPS: SetupStep[] = ["linked", "screen", "permissions", "clicker_found", "clicker_connected", "clicker_wifi",
  "clicker_online", "test_tap", "ready"];

export function stepTitle(step: SetupStep, platform: PhoneSummary["platform"]): string {
  switch (step) {
    case "linked": return "Linked to Phonepilot";
    case "screen": return "AI can see the screen";
    case "permissions": return platform === "ios" ? "AssistiveTouch on" : "Notifications on";
    case "clicker_found": return "Phonepilot Keyboard found";
    case "clicker_connected": return "Phonepilot Keyboard connected";
    case "clicker_wifi": return "Phonepilot Keyboard on Wi-Fi";
    case "clicker_online": return "Phonepilot Keyboard online";
    case "test_tap": return "Test tap";
    case "ready": return "Ready";
  }
}

/** What the phone shows next to a step that isn't done yet: the one thing to do on it. */
export function stepHint(step: SetupStep, platform: PhoneSummary["platform"]): string {
  switch (step) {
    case "linked": return "Scan the code with the phone's camera.";
    case "screen": return platform === "ios" ? "On the iPhone, tap Show screen to the AI." : "On the phone, tap Let the AI see the screen.";
    case "permissions": return platform === "ios" ? "Turn on AssistiveTouch when Phonepilot asks." : "Allow notifications when Phonepilot asks.";
    default: return "";
  }
}

/** The Add phone steps: linking and letting the AI see the screen. The Clicker comes after. */
export const ADD_PHONE_STEPS: SetupStep[] = ["linked", "screen", "permissions"];

// ── The Loop (design/prototypes/1-the-loop.html) ──────────────────────────────────────────────────────────────────
// The AI can use a phone only when a loop is closed: it sees the screen (eyes), thinks here on the computer, and
// touches through the Keyboard (hands). The same three links as the iPhone app's ring.
export type LinkState = "on" | "off" | "pending" | "broken";
export type Loop = {
  /** The phone ↔ this computer: the phone is sharing its screen. */
  eyes: LinkState;
  /** The Keyboard ↔ the phone: attached here and connected (on an iPhone, AssistiveTouch too, unless the hub switches it). */
  touch: LinkState;
  /** This computer ↔ the Keyboard: online and taking orders. */
  hands: LinkState;
};
export type LoopMood = "setup" | "ready" | "working" | "waking" | "broken" | "offline";

export function loopOf(p: PhoneSummary): Loop {
  const c = p.clicker;
  const eyes: LinkState = p.online ? "on" : p.bringUp ? "pending" : "off";
  const hands: LinkState = c.state === "none" ? "off" : c.online ? "on" : c.state === "here" ? "broken" : "off";
  let touch: LinkState = "off";
  if (c.state === "pending") touch = "pending";
  else if (c.state === "here" && c.online && c.connected) touch = p.hands && !p.hands.auto && p.hands.state === "off" ? "off" : "on";
  return { eyes, touch, hands };
}

export function loopMood(p: PhoneSummary): LoopMood {
  if (p.activeRunId) return "working";
  if (p.bringUp) return "waking";
  const l = loopOf(p);
  if (l.hands === "broken") return "broken";
  if (l.eyes === "on" && l.touch === "on" && l.hands === "on") return "ready";
  // Set up before, just not sharing now (asleep, or the app closed): not a setup gap.
  if (!p.online && p.clicker.state === "here" && p.setup.ready?.state === "done") return "offline";
  return "setup";
}

/** The ring's centre word: "2 of 4" (linked counts as the first step), "Ready", "Working"… */
export function loopWord(p: PhoneSummary): string {
  const mood = loopMood(p);
  if (mood === "setup") {
    const l = loopOf(p);
    return `${1 + [l.eyes, l.touch, l.hands].filter((s) => s === "on").length} of 4`;
  }
  return { ready: "Ready", working: "Working", waking: "Waking", broken: "Broken", offline: "Offline" }[mood];
}

/** The ring in words: what each link does and how it stands. */
export function loopRows(p: PhoneSummary): { id: keyof Loop; state: LinkState; title: string; status: string }[] {
  const l = loopOf(p);
  const c = p.clicker;
  const eyes = { on: "Shared", pending: "Starting…", broken: "Stopped", off: p.lastSeen ? "Not shared now" : "Not shared yet" }[l.eyes];
  const touch = c.state === "none" ? "No Keyboard" : c.state === "pending" ? "Finish on the phone"
    : c.state === "elsewhere" ? `On ${c.onPhone?.name ?? "another phone"}` : !c.online ? "Can't tell"
    : !c.connected ? "Not connected" : l.touch === "off" ? "AssistiveTouch off" : p.platform === "ios" ? "Bluetooth · AssistiveTouch" : "Bluetooth";
  const hands = c.state === "none" ? "No Keyboard" : c.online ? "Online" : "Offline";
  return [
    { id: "eyes", state: l.eyes, title: "Sees the screen", status: eyes },
    { id: "touch", state: l.touch, title: "Taps and types on it", status: touch },
    { id: "hands", state: l.hands, title: "Keyboard takes orders", status: hands },
  ];
}
