// Unattended phones ("unattended", 2026-11-25): what the hub keeps about a phone nobody is holding, and the sentences it
// answers with. Pure helpers, used by DeviceHub and bringUp.ts. Sentences follow docs/decisions/copy-glossary.md.
import { SHARE_TEXT, UNLOCK_STOP_AFTER } from "@phonepilot/core";
import {
  type DeviceCommand, type PhoneState, type ScreenState, UNLOCK_MAX_ATTEMPTS, UNLOCK_WINDOW_MS, type UserAction, USER_ACTIONS_MAX,
} from "@phonepilot/contracts";

/** "twice", "3 times": how many tries the stop after failures allows (UNLOCK_STOP_AFTER). */
const stopTimes = UNLOCK_STOP_AFTER === 2 ? "twice" : `${UNLOCK_STOP_AFTER} times`;

/** People-facing sentences (ApiError.detail) of the unattended routes. */
export const TEXT = {
  phoneOffline: "The phone isn't connected. Open Phonepilot on it.",
  notSharing: "The phone isn't sharing its screen. Open Phonepilot and tap Show screen to the AI.",
  clickerOffline: "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi, then try again.",
  needsClicker: "Attach a Phonepilot Keyboard so the AI can work on this phone.",
  otherPhone: (name: string) => `The Phonepilot Keyboard is on another phone. Tap Use it here on ${name}, then try again.`,
  notConnected: (name: string) => `The Phonepilot Keyboard isn't connected to ${name} over Bluetooth. Keep it close to the phone, then try again.`,
  updateForUnlock: "Update the Phonepilot Keyboard to 0.3.5 so it can unlock this phone.",
  noCode: (name: string) => `${name} is locked and the Phonepilot Keyboard has no unlock code for it. Save one on the website, or unlock it by hand.`,
  codeFailed: (name: string) => `The unlock code didn't work on ${name}. Check the code saved on the website, or unlock it by hand.`,
  stillLocked: (name: string) => `${name} is still on its lock screen. Unlock it by hand, or try again.`,
  tooManyTries: (name: string, minutes: number) => `The unlock code was typed on ${name} ${UNLOCK_MAX_ATTEMPTS} times in the last `
    + `${Math.round(UNLOCK_WINDOW_MS / 60_000)} minutes. So it doesn't lock itself out, try again in ${minutes} `
    + `${minutes === 1 ? "minute" : "minutes"}, or unlock it by hand.`,
  /** The stop after failures (UNLOCK_STOP_AFTER), on a phone with an unlock code saved. */
  stoppedTrying: (name: string) => `Phonepilot tried to unlock ${name} ${stopTimes} and it stayed locked, so it has stopped trying: `
    + "more wrong tries could lock the phone for a long time. Unlock it by hand, or save its unlock code again on the website.",
  /** The same stop on an iPhone with no code saved: its tries were opening the Phonepilot app blind. */
  stoppedOpening: (name: string) => `Phonepilot tried to open the Phonepilot app on ${name} ${stopTimes} and it didn't start showing its `
    + "screen, so it has stopped trying: if the phone is locked, more tries could lock it for a long time. Unlock it and open "
    + "Phonepilot on it by hand, or save its unlock code on the website.",
  shareNotLearned: (name: string) => `${name} can't start showing its screen by itself yet. Start it once by hand in the Phonepilot app, then `
    + "choose Teach on the website.",
  shareDidNotStart: (name: string) => `${name} didn't start showing its screen. Open Phonepilot on it and tap Show screen to the AI.`,
  tookTooLong: (name: string) => `Waking ${name} took too long. Try again.`,
  wontWake: (name: string) => `${name} didn't turn its screen on. Check that it is charged, then try again.`,
  codeNeedsScreen: (name: string) => `The unlock code for ${name} is only typed when its lock screen can be seen, so use Unlock `
    + "once its screen shows.",
  sharePromptMissing: (name: string) => `${name} didn't offer to start showing its screen. In the Phonepilot app on it, check that `
    + "Start sharing when Phonepilot opens is on, or open Phonepilot on it once by hand.",
  busyWaking: (name: string) => `Phonepilot is waking ${name}. Try again in a moment.`,
  bringUpStopped: (name: string) => `Phonepilot stopped waking ${name}.`,
  /** hands: the hub runs the AssistiveTouch Shortcut on an iPhone (DeviceHub handsOn / handsOff). */
  busyHands: (name: string) => `Phonepilot is switching AssistiveTouch on ${name}. Try again in a moment.`,
  handsStopped: (name: string) => `Phonepilot stopped switching AssistiveTouch on ${name}.`,
  unlockStopped: (name: string) => `Phonepilot stopped unlocking ${name}.`,
  aiStopped: "The AI was stopped on this phone. Send the task again to carry on.",
  keyboardOnOtherPhone: (name: string) => `The Phonepilot Keyboard is connected to another phone right now, so it didn't type the `
    + `unlock code on ${name}. Try again in a moment, or tap Use it here on ${name}.`,
  liveTimeout: "The phone didn't send its screen in time. Try again.",
  secretAsCommand: "The unlock code can't be sent as a command. Save it on the phone's page, and use Unlock to type it.",
  codeNotSaved: "The Phonepilot Keyboard couldn't save the unlock code. Try again.",
  iphoneOnly: "Only an iPhone needs this.",
  noStopSharing: (name: string) => `Couldn't find the Stop sharing button in the Phonepilot app on ${name}. Check that it is showing its screen `
    + "and the Phonepilot app is up to date, or mark the Start Sharing button by hand on the website.",
  noStopBroadcast: (name: string) => `Couldn't find the Stop Sharing button of the iPhone's screen sharing sheet on ${name} after `
    + "tapping Stop sharing. Mark the Start Sharing button by hand on the website.",
} as const;

/** A PhoneState as the hub keeps it (the time it last changed). */
export interface ScreenInfo { screenOn: boolean; locked: boolean; secure?: boolean; at: number }

export function screenInfo(s: Pick<PhoneState, "screenOn" | "locked" | "secure">, at: number, prev?: ScreenInfo): ScreenInfo {
  const secure = s.secure ?? prev?.secure;
  return { screenOn: s.screenOn, locked: s.locked, ...(secure !== undefined ? { secure } : {}), at };
}

/** RigStatus.phones[].screen: off when the display is off (locked or not), locked when the lock screen is up, else on. */
export function screenOf(s: ScreenInfo | undefined): ScreenState | undefined {
  if (!s) return undefined;
  if (!s.screenOn) return "off";
  return s.locked ? "locked" : "on";
}

/** UNLOCK_MAX_ATTEMPTS per phone per UNLOCK_WINDOW_MS: the tries still inside the window. */
export function recentTries(tries: number[] | undefined, now: number): number[] {
  return (tries ?? []).filter((t) => now - t < UNLOCK_WINDOW_MS);
}

/** null when another try is allowed now, else the minutes until it is (rounded up, at least 1). */
export function minutesUntilNextTry(tries: number[] | undefined, now: number): number | null {
  const recent = recentTries(tries, now);
  if (recent.length < UNLOCK_MAX_ATTEMPTS) return null;
  const oldest = Math.min(...recent);
  return Math.max(1, Math.ceil((oldest + UNLOCK_WINDOW_MS - now) / 60_000));
}

/** USER_ACTIONS: the person's command as the AI is told about it (type text cut to 200 characters). */
export const USER_TYPE_MAX = 200;
export function userAction(cmd: DeviceCommand, ok: boolean, ts: number): UserAction {
  const c = cmd.op === "type" && cmd.text.length > USER_TYPE_MAX ? { ...cmd, text: cmd.text.slice(0, USER_TYPE_MAX) } : cmd;
  return { ts, cmd: c, ok };
}

/** Appends `a`, keeping the newest USER_ACTIONS_MAX (oldest dropped). */
export function pushUserAction(list: UserAction[] | undefined, a: UserAction): UserAction[] {
  return [...(list ?? []), a].slice(-USER_ACTIONS_MAX);
}

/** USER_ACTIONS_HEADER stays under this many bytes (Node rejects very large headers, and the whole response is lost). */
export const USER_ACTIONS_HEADER_MAX = 6_000;

/**
 * The USER_ACTIONS_HEADER value: encodeURIComponent of the UserActions JSON, dropping the oldest actions until it fits in
 * maxBytes (ASCII after encoding, so characters = bytes). null when not even the newest one fits.
 */
export function userActionsHeader(actions: UserAction[], maxBytes = USER_ACTIONS_HEADER_MAX): string | null {
  for (let from = 0; from < actions.length; from++) {
    const value = encodeURIComponent(JSON.stringify({ actions: actions.slice(from) }));
    if (value.length <= maxBytes) return value;
  }
  return null;
}

/** The commands that carry or type the unlock code: only the passcode / unlock / wake routes may send them. */
export const isSecretCommand = (cmd: { op: string }): boolean => cmd.op === "set_secret" || cmd.op === "type_secret";

/** An OCR box as the phone reports it (0..1 of the frame). */
export interface TextBox { text: string; x: number; y: number; w: number; h: number }

/** The first box containing `text` (case-insensitive), or null. */
export function findText<B extends TextBox>(ocr: readonly B[], text: string): B | null {
  const want = text.toLowerCase();
  return ocr.find((b) => b.text.toLowerCase().includes(want)) ?? null;
}

export const centreOf = (b: TextBox): { x: number; y: number } => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/**
 * iOS's broadcast sheet on screen: its Stop button (SHARE_TEXT.sheetStop), counted only below the sheet's title
 * (SHARE_TEXT.sheetTitle). iOS 27's "Stop Sharing" also matches PhoneBridge's own "Stop sharing" button, which is never
 * under a "Screen Sharing" title; without the title nothing counts. null when the sheet isn't seen.
 */
export function sheetStop<B extends TextBox>(ocr: readonly B[]): B | null {
  const title = SHARE_TEXT.sheetTitle.map((t) => findText(ocr, t)).find((b) => b !== null);
  if (!title) return null;
  const below = (b: B) => b.y > title.y + title.h / 2;
  for (const t of SHARE_TEXT.sheetStop) {
    const hit = ocr.find((b) => b.text.toLowerCase().includes(t.toLowerCase()) && below(b));
    if (hit) return hit;
  }
  return null;
}
