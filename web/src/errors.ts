// Every failure in plain words: what happened and what to do. Never a code, never a system word.
import { ApiRequestError, errorCode } from "./api";

const TEXT: Record<string, string> = {
  needs_clicker: "Attach a Phonepilot Keyboard so the AI can work on this phone.",
  phone_offline: "The phone isn't connected. Open Phonepilot on it.",
  bridge_offline: "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi, then try again.",
  runner_offline: "The AI isn't running on your computer. Start the AI on your Mac, then try again.",
  paused: "The AI was stopped on this phone. Send the task again to carry on.",
  busy: "The AI is busy with another task on this Phonepilot Keyboard. Wait for it to finish, or stop it.",
  timeout: "The Phonepilot Keyboard didn't answer in time. Try again.",
  unauthorized: "You were signed out. Reload the page to sign in again.",
  not_found: "It isn't there any more.",
  not_implemented: "This isn't available yet.",
  unsupported_on_platform: "This phone can't do that.",
  bad_request: "That didn't look right. Check it and try again.",
  bad_response: "Phonepilot sent something this page can't read. Reload the page.",
  network_error: "Couldn't reach Phonepilot. Check your connection.",
  internal: "Phonepilot hit a problem. Try again.",
  phone_locked: "The phone is still locked. Unlock it on the phone, then try again.",
};

/** Server details that are already written for people (the cloud's 409 conflict and busy texts) are shown as they are. */
const PLAIN_DETAIL = new Set(["conflict", "busy", "needs_clicker"]);

export function errorText(e: unknown): string {
  const code = errorCode(e);
  if (e instanceof ApiRequestError && e.detail && PLAIN_DETAIL.has(code)) return e.detail;
  return TEXT[code] ?? "Something went wrong. Try again.";
}

export const isNeedsClicker = (e: unknown) => errorCode(e) === "needs_clicker";

/**
 * For the unattended routes (wake, unlock, lock, unlock code, Teach): their `detail` is a sentence written for people
 * ("Update the Clicker to 0.3.5 …", "No unlock code is saved for iQOO."), so it is shown as it is. A detail that isn't a
 * sentence (a developer note) falls back to errorText.
 */
export function sentenceText(e: unknown): string {
  // A sentence: words, ending in . ! or ? (names may start in lower case: "iQOO is locked.").
  if (e instanceof ApiRequestError && e.detail && /^\S+\s.*[.!?]$/s.test(e.detail.trim())) return e.detail.trim();
  return errorText(e);
}

/**
 * A command the Clicker answered with ok:false, in the words the phone apps use (AttachFlow.explainAck), said about
 * the phone by name because this is the computer.
 */
export function ackText(err: string | undefined, phoneName: string): string {
  switch (err) {
    case "ble_disconnected": return `The Phonepilot Keyboard isn't connected to ${phoneName} over Bluetooth. Keep it close to the phone and try again.`;
    case "busy": return "The Phonepilot Keyboard is still busy with the last one. Try again in a moment.";
    case "unsupported_in_mode": return `The Phonepilot Keyboard is set up for another phone right now. Choose Use it here on ${phoneName}, then try again.`;
    case "timeout": return "The Phonepilot Keyboard didn't answer in time. Try again.";
    case "paused": return "The Phonepilot Keyboard is paused. Try again in a moment.";
    default: return "The Phonepilot Keyboard didn't manage that. Try again.";
  }
}
